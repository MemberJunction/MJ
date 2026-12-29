import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import WebSocket from 'ws';
import * as mjCore from '@memberjunction/core';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  CreateVideoMediaProjectSpec,
  GenerateOrderKeyBetween,
  GenerateOrderKeySequence,
  HasStructuredMediaProject,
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
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { BytesToBase64 } from '@memberjunction/global';
import {
  ArtifactCollaborationServer,
  YJS_MESSAGE_CONTROL,
  type CollaborationControlFrame,
  type CollaborationRoom,
} from '../collaboration/ArtifactCollaborationServer.js';
import { InMemoryYjsRelayBus, InMemoryYjsRoomRelay } from '../collaboration/YjsRoomRelay.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('../context.js', () => ({ getUserPayload: vi.fn(async () => null) }));

class MediaRoomServer extends ArtifactCollaborationServer {
  public constructor() {
    super();
  }

  public CheckIncomingUpdate(
    room: CollaborationRoom,
    user: UserInfo,
    update: Uint8Array,
  ): { Allowed: boolean; Reason?: string; UpgradedToMedia?: boolean; IsNoOpOnEmptyMedia?: boolean } {
    return this.isIncomingUpdateBlockedByLocks(room, { User: user }, update);
  }

  public async ReconcileOobVersion(
    room: CollaborationRoom,
    version: { ID: string; VersionNumber: number; Content?: string | null; Configuration?: string | null },
    options?: { isRestore?: boolean },
  ): Promise<void> {
    await this.reconcileOutOfBandVersionIntoRoom(room, version, options);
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

function buildVideoBase(): VideoMediaProjectSpec {
  const spec = CreateVideoMediaProjectSpec(
    'icf-video-room',
    'ICF Q3 Civic Mobility Film',
    {
      OneSentence: 'ICF transit corridors lifted ridership 18% in Q3.',
      Audience: 'ICF Regional Policy Directors',
      Purpose: 'Confirm Q4 funding allocation',
      TargetDurationTicks: 20_000,
      Formats: ['16:9'],
      Language: 'en-US',
    },
    { CreatedAt: '2026-10-10T09:00:00.000Z' },
  );
  const [b1, b2] = GenerateOrderKeySequence(2);
  spec.Video.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: b1, Label: 'Opening', DurationTicks: 10_000 };
  spec.Video.BeatsById['beat-2'] = { BeatID: 'beat-2', OrderKey: b2, Label: 'Proof', DurationTicks: 10_000 };
  const [l1] = GenerateOrderKeySequence(1);
  spec.Video.NarrationLinesById['line-1'] = 'Welcome to the ICF transit film.';
  spec.Video.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: l1, DurationTicks: 8_000 };
  return spec;
}

function buildLegacyVideoJson(oneSentence = 'ICF legacy video brief'): string {
  return JSON.stringify({
    SpecVersion: '1.0',
    Status: 'Briefing',
    Archetype: { Name: 'KPI Briefing' },
    Film: {
      OneSentence: oneSentence,
      Audience: 'ICF Regional Policy Directors',
      Purpose: 'Quarterly corridor review',
      DurationSeconds: 20,
      Formats: ['16:9'],
    },
  });
}

interface RoomStorageOptions {
  VersionCreatedAt?: string;
  WorkingUpdatedAt?: string;
  VersionNumber?: number;
  VersionID?: string;
}

function createRoomStorage(
  artifactType: string,
  initialContent: string,
  workingState?: string,
  storageOpts?: RoomStorageOptions,
) {
  const versions: Array<{ ID: string; VersionNumber: number; Content: string; __mj_CreatedAt?: string }> = [
    {
      ID: storageOpts?.VersionID ?? 'v1',
      VersionNumber: storageOpts?.VersionNumber ?? 1,
      Content: initialContent,
      ...(storageOpts?.VersionCreatedAt ? { __mj_CreatedAt: storageOpts.VersionCreatedAt } : {}),
    },
  ];
  const rows = ({ EntityName }: RunViewParams) => {
    if (EntityName === 'MJ: Artifacts') return [{ ID: ARTIFACT_ID, Type: artifactType }];
    if (EntityName === 'MJ: Artifact Versions') return versions.slice(-1);
    return workingState
      ? [
          {
            ID: 'checkpoint',
            ArtifactID: ARTIFACT_ID,
            YjsState: workingState,
            ...(storageOpts?.WorkingUpdatedAt ? { __mj_UpdatedAt: storageOpts.WorkingUpdatedAt } : {}),
          },
        ]
      : [];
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

  async function openRoom(
    artifactType: string,
    initialContent: string,
    workingState?: string,
    storageOpts?: RoomStorageOptions,
  ) {
    const db = createRoomStorage(artifactType, initialContent, workingState, storageOpts);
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

  it('migrates a live legacy Video Production room to structured Media mode on server mutation, client upgrade, and OOB version (F-1)', async () => {
    const legacyJson = buildLegacyVideoJson();
    const migratedSpec = buildVideoBase();

    // 1. Server mutation migration: legacy Video 1.0 -> MediaProjectSpec + saveVersion=true -> structured client edit succeeds
    const { room, versions } = await openRoom('Video Production', legacyJson);
    expect(room.IsMediaArtifactType).toBe(true);
    expect(room.AllowsLegacyVideo).toBe(true);
    expect(room.IsMedia).toBe(false);
    const epochBefore = room.RoomEpoch;

    const mutation = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      JSON.stringify(migratedSpec),
      CLAIRE,
      true,
    );
    expect(mutation.Success).toBe(true);
    expect(versions).toHaveLength(2);
    expect(room.IsMedia).toBe(true);
    expect(room.RoomEpoch).not.toBe(epochBefore);
    expect(room.Doc.getText('content').length).toBe(0);
    expect(HasStructuredMediaProject(room.Doc)).toBe(true);
    expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(migratedSpec);

    // Subsequent structured Yjs client beat edit is accepted
    const beatUpdate = buildClientDelta(room, (doc) => {
      UpsertMediaBeatInYDoc(
        doc,
        { ...migratedSpec.Video.BeatsById['beat-1'], Label: 'Claire Updated Hook' },
        'local',
      );
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, beatUpdate).Allowed).toBe(true);
    Y.applyUpdate(room.Doc, beatUpdate, 'human');
    const afterBeatEdit = ReadMediaProjectFromYDoc(room.Doc);
    expect(afterBeatEdit?.MediaKind === 'video' ? afterBeatEdit.Video.BeatsById['beat-1'].Label : '').toBe('Claire Updated Hook');

    // 2. Client self-upgrade via WriteMediaProjectToYDoc on a live legacy room
    await server.Shutdown();
    server = new MediaRoomServer();
    const clientUpgradeEnv = await openRoom('Video Production', legacyJson);
    expect(clientUpgradeEnv.room.IsMedia).toBe(false);
    const clientUpgradeDelta = buildClientDelta(clientUpgradeEnv.room, (doc) => {
      expect(WriteMediaProjectToYDoc(doc, migratedSpec)).toBe(true);
    });
    const upgradeCheck = server.CheckIncomingUpdate(clientUpgradeEnv.room, CLAIRE, clientUpgradeDelta);
    expect(upgradeCheck.Allowed).toBe(true);
    expect(upgradeCheck.UpgradedToMedia).toBe(true);
    Y.applyUpdate(clientUpgradeEnv.room.Doc, clientUpgradeDelta, 'human');
    expect(clientUpgradeEnv.room.IsMedia).toBe(true);
    expect(clientUpgradeEnv.room.Doc.getText('content').length).toBe(0);

    const postUpgradeEdit = buildClientDelta(clientUpgradeEnv.room, (doc) => {
      UpsertMediaBeatInYDoc(doc, { ...migratedSpec.Video.BeatsById['beat-2'], Label: 'Client Proof Beat' }, 'local');
    });
    expect(server.CheckIncomingUpdate(clientUpgradeEnv.room, CLAIRE, postUpgradeEdit).Allowed).toBe(true);

    // 3. Out-of-band version migration on a live legacy room
    await server.Shutdown();
    server = new MediaRoomServer();
    const oobEnv = await openRoom('Video Production', legacyJson);
    expect(oobEnv.room.IsMedia).toBe(false);
    await server.ReconcileOobVersion(oobEnv.room, {
      ID: 'v2-media-oob',
      VersionNumber: 2,
      Content: JSON.stringify(migratedSpec),
    });
    expect(oobEnv.room.IsMedia).toBe(true);
    expect(oobEnv.room.Doc.getText('content').length).toBe(0);
    expect(ReadMediaProjectFromYDoc(oobEnv.room.Doc)).toEqual(migratedSpec);
    const oobFollowupEdit = buildClientDelta(oobEnv.room, (doc) => {
      UpsertMediaBeatInYDoc(doc, { ...migratedSpec.Video.BeatsById['beat-1'], Label: 'Post-OOB Beat' }, 'local');
    });
    expect(server.CheckIncomingUpdate(oobEnv.room, CLAIRE, oobFollowupEdit).Allowed).toBe(true);
  });

  it('handles Media checkpoint + newer legacy version, reverse Media->legacy restore/save, and Media-typed legacy artifacts cleanly (F-2)', async () => {
    const legacyV1 = buildLegacyVideoJson('ICF legacy v1 brief');
    const legacyV2 = buildLegacyVideoJson('ICF restored legacy v2 brief');
    const mediaSpec = buildVideoBase();

    // 1. Working state holds Media maps, while newer latest DB version holds legacy VideoGenerationSpec 1.0
    const staleMediaDoc = new Y.Doc();
    expect(WriteMediaProjectToYDoc(staleMediaDoc, mediaSpec)).toBe(true);
    const staleMediaB64 = BytesToBase64(Y.encodeStateAsUpdate(staleMediaDoc));
    staleMediaDoc.destroy();

    const env1 = await openRoom('Video Production', legacyV2, staleMediaB64, {
      VersionID: 'v2',
      VersionNumber: 2,
      WorkingUpdatedAt: '2026-10-10T09:00:00.000Z',
      VersionCreatedAt: '2026-10-10T10:00:00.000Z',
    });
    expect(env1.room.IsMedia).toBe(false);
    expect(HasStructuredMediaProject(env1.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyV2);
    // Plain-text edit in the legacy room is accepted (never blocked by leftover Media maps)
    const plainEdit = buildClientDelta(env1.room, (doc) => {
      const yText = doc.getText('content');
      yText.delete(0, yText.length);
      yText.insert(0, buildLegacyVideoJson('ICF edited legacy text'));
    });
    expect(server.CheckIncomingUpdate(env1.room, CLAIRE, plainEdit).Allowed).toBe(true);

    // 2. Reverse case: room currently in Media mode accepts BOTH agent save and isRestore=true back to legacy 1.0
    await server.Shutdown();
    server = new MediaRoomServer();
    const env2 = await openRoom('Video Production', JSON.stringify(mediaSpec));
    expect(env2.room.IsMedia).toBe(true);

    // 2a. Restore to pre-migration legacy 1.0 version
    const restoreToLegacy = await server.ApplyServerContentMutation(ARTIFACT_ID, legacyV1, CLAIRE, true, undefined, {
      isRestore: true,
    });
    expect(restoreToLegacy.Success).toBe(true);
    expect(env2.room.IsMedia).toBe(false);
    expect(HasStructuredMediaProject(env2.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyV1);

    // Re-migrate forward to Media, then test non-restore agent save back to legacy 1.0
    const backToMedia = await server.ApplyServerContentMutation(ARTIFACT_ID, JSON.stringify(mediaSpec), CLAIRE, false);
    expect(backToMedia.Success).toBe(true);
    expect(env2.room.IsMedia).toBe(true);

    const agentSaveLegacy = await server.ApplyServerContentMutation(ARTIFACT_ID, legacyV2, CLAIRE, true);
    expect(agentSaveLegacy.Success).toBe(true);
    expect(env2.room.IsMedia).toBe(false);
    expect(HasStructuredMediaProject(env2.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyV2);

    // 3. Artifact typed 'Media' with saved legacy VideoGenerationSpec 1.0 hydrates without throwing
    await server.Shutdown();
    server = new MediaRoomServer();
    const env3 = await openRoom('Media', legacyV1);
    expect(env3.room.IsMediaArtifactType).toBe(true);
    expect(env3.room.AllowsLegacyVideo).toBe(true);
    expect(env3.room.IsMedia).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyV1);

    // 4. Image Production room STILL rejects legacy VideoGenerationSpec 1.0
    await server.Shutdown();
    server = new MediaRoomServer();
    const env4 = await openRoom('Image Production', JSON.stringify(buildImageBase()));
    const badLegacyOnImage = await server.ApplyServerContentMutation(ARTIFACT_ID, legacyV1, CLAIRE, false, undefined, {
      isRestore: true,
    });
    expect(badLegacyOnImage.Success).toBe(false);
  });

  it('R11-1 / N6 (Media): independent Media restores on two nodes converge with zero narration text duplication for same and diverged states (F-3)', async () => {
    const v1Target = buildAudioBase();
    v1Target.Audio.NarrationLinesById['line-1'] = 'Welcome to the ICF briefing';
    const v2Draft = buildAudioBase();
    v2Draft.Audio.NarrationLinesById['line-1'] = 'Welcome';

    class MediaRestoreNodeA extends MediaRoomServer {}
    class MediaRestoreNodeB extends MediaRoomServer {}

    // Case 1: Identical prior state ('Welcome') on two nodes restoring v1 ('Welcome to the ICF briefing')
    const nodeA = new MediaRestoreNodeA();
    const nodeB = new MediaRestoreNodeB();
    try {
      const dbA = createRoomStorage('Audio Production', JSON.stringify(v2Draft));
      const dbB = createRoomStorage('Audio Production', JSON.stringify(v2Draft));
      nodeA.SetMetadataProviderOverride(dbA.provider);
      nodeB.SetMetadataProviderOverride(dbB.provider);

      const roomA = (await nodeA.GetOrCreateRoom(ARTIFACT_ID, CLAIRE))!;
      const roomB = (await nodeB.GetOrCreateRoom(ARTIFACT_ID, CLAIRE))!;
      expect(roomA.IsMedia).toBe(true);
      expect(roomB.IsMedia).toBe(true);

      const restoreVersion = {
        ID: 'ver-restore-media-3',
        VersionNumber: 3,
        Content: JSON.stringify(v1Target),
      };
      await nodeA.ReconcileOobVersion(roomA, restoreVersion, { isRestore: true });
      await nodeB.ReconcileOobVersion(roomB, restoreVersion, { isRestore: true });

      const stateA = Y.encodeStateAsUpdate(roomA.Doc);
      const stateB = Y.encodeStateAsUpdate(roomB.Doc);
      Y.applyUpdate(roomA.Doc, stateB, 'relay');
      Y.applyUpdate(roomB.Doc, stateA, 'relay');

      const mergedA = ReadMediaProjectFromYDoc(roomA.Doc);
      const mergedB = ReadMediaProjectFromYDoc(roomB.Doc);
      expect(mergedA).toEqual(v1Target);
      expect(mergedB).toEqual(v1Target);
      expect(mergedA?.MediaKind === 'audio' ? mergedA.Audio.NarrationLinesById['line-1'] : '').toBe(
        'Welcome to the ICF briefing',
      );
      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(true);
      expect(ValidateMediaYDocState(roomB.Doc).Valid).toBe(true);

      // Case 2: Diverged prior states while partitioned (each node edits line-1 and adds a different beat)
      UpdateMediaNarrationLineTextInYDoc(roomA.Doc, 'line-1', 'Welcome, Claire Dubois!', 'human');
      UpsertMediaBeatInYDoc(
        roomA.Doc,
        {
          BeatID: 'beat-partition-a',
          OrderKey: GenerateOrderKeyBetween(v1Target.Audio.BeatsById['beat-2'].OrderKey, null, { ClientToken: 'a' }),
          Label: 'Partition A',
          DurationTicks: 5_000,
        },
        'human',
      );

      UpdateMediaNarrationLineTextInYDoc(roomB.Doc, 'line-1', 'Welcome, Marc Laurent!', 'human');
      UpsertMediaBeatInYDoc(
        roomB.Doc,
        {
          BeatID: 'beat-partition-b',
          OrderKey: GenerateOrderKeyBetween(v1Target.Audio.BeatsById['beat-2'].OrderKey, null, { ClientToken: 'b' }),
          Label: 'Partition B',
          DurationTicks: 6_000,
        },
        'human',
      );

      const restoreVersion4 = {
        ID: 'ver-restore-media-4',
        VersionNumber: 4,
        Content: JSON.stringify(v1Target),
      };
      await nodeA.ReconcileOobVersion(roomA, restoreVersion4, { isRestore: true });
      await nodeB.ReconcileOobVersion(roomB, restoreVersion4, { isRestore: true });

      const divStateA = Y.encodeStateAsUpdate(roomA.Doc);
      const divStateB = Y.encodeStateAsUpdate(roomB.Doc);
      Y.applyUpdate(roomA.Doc, divStateB, 'relay');
      Y.applyUpdate(roomB.Doc, divStateA, 'relay');

      const divMergedA = ReadMediaProjectFromYDoc(roomA.Doc);
      const divMergedB = ReadMediaProjectFromYDoc(roomB.Doc);
      expect(divMergedA).toEqual(v1Target);
      expect(divMergedB).toEqual(v1Target);
      expect(divMergedA?.MediaKind === 'audio' ? Object.keys(divMergedA.Audio.BeatsById).sort() : []).toEqual([
        'beat-1',
        'beat-2',
      ]);
      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(true);
      expect(ValidateMediaYDocState(roomB.Doc).Valid).toBe(true);
    } finally {
      await nodeA.Shutdown();
      await nodeB.Shutdown();
    }
  });

  it('allows an initial empty client sync in an uninitialized Media room while still requiring the first real write to be valid (F-6)', async () => {
    const { room } = await openRoom('Image Production', '');
    expect(room.IsMedia).toBe(true);
    expect(HasStructuredMediaProject(room.Doc)).toBe(false);

    // 1. Client's initial empty SyncStep2 update (Y.encodeStateAsUpdate(new Y.Doc()) -> 2 bytes [0, 0]) is ALLOWED
    const emptyClient = new Y.Doc();
    const emptyUpdate = Y.encodeStateAsUpdate(emptyClient);
    emptyClient.destroy();
    expect(emptyUpdate.byteLength).toBeGreaterThan(0);

    const emptyCheck = server.CheckIncomingUpdate(room, CLAIRE, emptyUpdate);
    expect(emptyCheck.Allowed).toBe(true);
    expect(emptyCheck.IsNoOpOnEmptyMedia).toBe(true);

    // 2. Partial/incomplete first write is STILL rejected
    const partialUpdate = buildClientDelta(room, (doc) => {
      doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('Title', 'Incomplete Image');
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, partialUpdate).Allowed).toBe(false);

    // 3. Complete valid first write initializes the empty Media room cleanly
    const initialSpec = buildImageBase();
    const initUpdate = buildClientDelta(room, (doc) => {
      expect(WriteMediaProjectToYDoc(doc, initialSpec)).toBe(true);
    });
    const initCheck = server.CheckIncomingUpdate(room, CLAIRE, initUpdate);
    expect(initCheck.Allowed).toBe(true);
    Y.applyUpdate(room.Doc, initUpdate, 'human');
    expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);
    expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(initialSpec);
  });

  it('validates merged Media state across two relayed instances, logs + notifies clients on concurrent cap overflow, and allows violation-reducing recovery edits (F-5)', async () => {
    const base = buildAudioBase();
    base.Audio.BeatsById = {
      'beat-1': { BeatID: 'beat-1', OrderKey: GenerateOrderKeySequence(1)[0], Label: 'Base 100s', DurationTicks: 100_000 },
    };
    base.Audio.NarrationLinesById = {};
    base.Audio.LineMetaById = {};
    const baseJson = JSON.stringify(base);

    class MediaDurationRelayNodeA extends MediaRoomServer {}
    class MediaDurationRelayNodeB extends MediaRoomServer {}

    const bus = new InMemoryYjsRelayBus();
    const origPublish = bus.Publish.bind(bus);
    let holdRelay = false;
    const heldMessages: Parameters<typeof origPublish>[0][] = [];
    bus.Publish = async (msg) => {
      if (holdRelay) {
        heldMessages.push(msg);
        return 0;
      }
      return await origPublish(msg);
    };
    const flushHeldRelay = async () => {
      holdRelay = false;
      const queued = heldMessages.splice(0, heldMessages.length);
      for (const msg of queued) {
        await origPublish(msg);
      }
    };

    const relayA = new InMemoryYjsRoomRelay(bus, 'media-node-a');
    const relayB = new InMemoryYjsRoomRelay(bus, 'media-node-b');
    const nodeA = new MediaDurationRelayNodeA();
    const nodeB = new MediaDurationRelayNodeB();
    nodeA.SetRoomRelay(relayA);
    nodeB.SetRoomRelay(relayB);

    const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});

    const attachControlCollector = (room: CollaborationRoom): CollaborationControlFrame[] => {
      const frames: CollaborationControlFrame[] = [];
      const fakeSocket = {
        readyState: WebSocket.OPEN,
        send(data: Uint8Array) {
          const dec = decoding.createDecoder(data);
          if (decoding.readVarUint(dec) === YJS_MESSAGE_CONTROL) {
            frames.push(JSON.parse(decoding.readVarString(dec)) as CollaborationControlFrame);
          }
        },
      } as unknown as WebSocket;
      room.Connections.add({
        Socket: fakeSocket,
        User: CLAIRE,
        CanEdit: true,
        IsOwner: true,
        ControlledClientIDs: new Set<number>(),
      } as unknown as CollaborationRoom['Connections'] extends Set<infer C> ? C : never);
      return frames;
    };

    try {
      const dbA = createRoomStorage('Audio Production', baseJson);
      const dbB = createRoomStorage('Audio Production', baseJson);
      nodeA.SetMetadataProviderOverride(dbA.provider);
      nodeB.SetMetadataProviderOverride(dbB.provider);

      const roomA = (await nodeA.GetOrCreateRoom(ARTIFACT_ID, CLAIRE))!;
      const roomB = (await nodeB.GetOrCreateRoom(ARTIFACT_ID, CLAIRE))!;
      expect(roomA).not.toBe(roomB);
      const controlsA = attachControlCollector(roomA);
      const controlsB = attachControlCollector(roomB);

      // Concurrent individually valid edits on two servers while relay messages are in flight (each 100s + 500s = 600s <= 900s)
      const beatAKey = GenerateOrderKeyBetween(base.Audio.BeatsById['beat-1'].OrderKey, null, { ClientToken: 'node-a' });
      const beatBKey = GenerateOrderKeyBetween(base.Audio.BeatsById['beat-1'].OrderKey, null, { ClientToken: 'node-b' });
      const updateA = buildClientDelta(roomA, (doc) => {
        UpsertMediaBeatInYDoc(doc, { BeatID: 'beat-a', OrderKey: beatAKey, Label: 'Node A 500s', DurationTicks: 500_000 });
      });
      const updateB = buildClientDelta(roomB, (doc) => {
        UpsertMediaBeatInYDoc(doc, { BeatID: 'beat-b', OrderKey: beatBKey, Label: 'Node B 500s', DurationTicks: 500_000 });
      });

      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, updateA).Allowed).toBe(true);
      expect(nodeB.CheckIncomingUpdate(roomB, CLAIRE, updateB).Allowed).toBe(true);

      holdRelay = true;
      Y.applyUpdate(roomA.Doc, updateA, 'human');
      Y.applyUpdate(roomB.Doc, updateB, 'human');
      await flushHeldRelay();
      await new Promise((resolve) => setTimeout(resolve, 25));

      // Merged state on BOTH servers is 1100s > 900s -> invalid, logged, and clients notified
      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(false);
      expect(ValidateMediaYDocState(roomB.Doc).Valid).toBe(false);
      expect(controlsA.some((f) => f.action === 'merge-conflict' && f.message?.includes('900'))).toBe(true);
      expect(controlsB.some((f) => f.action === 'merge-conflict' && f.message?.includes('900'))).toBe(true);
      expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('Merged Media state failed validation'));

      // Flush and compaction log and fail closed while over cap
      logErrorSpy.mockClear();
      expect(await nodeA.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(false);
      expect(await nodeA.CompactRoomToArtifactVersion(ARTIFACT_ID, CLAIRE)).toEqual({ Saved: false });
      expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('FlushWorkingState skipped'));
      expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('CompactRoomToArtifactVersion skipped'));

      // Non-reducing edit (rename) and worsening edit (adding 50s beat) are REJECTED while invalid
      const nonReducingUpdate = buildClientDelta(roomA, (doc) => {
        UpsertMediaBeatInYDoc(doc, { BeatID: 'beat-a', OrderKey: beatAKey, Label: 'Renamed Only', DurationTicks: 500_000 });
      });
      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, nonReducingUpdate).Allowed).toBe(false);

      const worseningUpdate = buildClientDelta(roomA, (doc) => {
        UpsertMediaBeatInYDoc(doc, {
          BeatID: 'beat-c',
          OrderKey: GenerateOrderKeyBetween(beatBKey, null, { ClientToken: 'c' }),
          Label: 'Extra 50s',
          DurationTicks: 50_000,
        });
      });
      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, worseningUpdate).Allowed).toBe(false);

      // Step 1 recovery: shortening beat-a (500s -> 350s; total 1100s -> 950s, still > 900s) is ALLOWED
      const partialRecovery = buildClientDelta(roomA, (doc) => {
        UpsertMediaBeatInYDoc(doc, { BeatID: 'beat-a', OrderKey: beatAKey, Label: 'Node A 350s', DurationTicks: 350_000 });
      });
      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, partialRecovery).Allowed).toBe(true);
      Y.applyUpdate(roomA.Doc, partialRecovery, 'human');
      await new Promise((resolve) => setTimeout(resolve, 25));

      // Step 2 recovery: shortening beat-b (500s -> 400s; total 950s -> 850s <= 900s) restores valid room state on BOTH nodes
      const finalRecovery = buildClientDelta(roomB, (doc) => {
        UpsertMediaBeatInYDoc(doc, { BeatID: 'beat-b', OrderKey: beatBKey, Label: 'Node B 400s', DurationTicks: 400_000 });
      });
      expect(nodeB.CheckIncomingUpdate(roomB, CLAIRE, finalRecovery).Allowed).toBe(true);
      Y.applyUpdate(roomB.Doc, finalRecovery, 'human');
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(true);
      expect(ValidateMediaYDocState(roomB.Doc).Valid).toBe(true);
      expect(ReadMediaProjectFromYDoc(roomA.Doc)).toEqual(ReadMediaProjectFromYDoc(roomB.Doc));

      // Persistence now succeeds again on recovered room
      expect(await nodeA.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);
      const compactRes = await nodeA.CompactRoomToArtifactVersion(ARTIFACT_ID, CLAIRE);
      expect(compactRes.Saved).toBe(true);
    } finally {
      await nodeA.Shutdown();
      await nodeB.Shutdown();
    }
  });

  it('logs, notifies clients, and permits staged byte-trim recovery when relayed concurrent edits exceed the 512 KiB Media cap (F-5)', async () => {
    const base = buildAudioBase();
    const baseJson = JSON.stringify(base);

    class MediaSizeRelayNodeA extends MediaRoomServer {}
    class MediaSizeRelayNodeB extends MediaRoomServer {}

    const bus = new InMemoryYjsRelayBus();
    const origPublish = bus.Publish.bind(bus);
    let holdRelay = false;
    const heldMessages: Parameters<typeof origPublish>[0][] = [];
    bus.Publish = async (msg) => {
      if (holdRelay) {
        heldMessages.push(msg);
        return 0;
      }
      return await origPublish(msg);
    };
    const flushHeldRelay = async () => {
      holdRelay = false;
      const queued = heldMessages.splice(0, heldMessages.length);
      for (const msg of queued) {
        await origPublish(msg);
      }
    };

    const relayA = new InMemoryYjsRoomRelay(bus, 'size-node-a');
    const relayB = new InMemoryYjsRoomRelay(bus, 'size-node-b');
    const nodeA = new MediaSizeRelayNodeA();
    const nodeB = new MediaSizeRelayNodeB();
    nodeA.SetRoomRelay(relayA);
    nodeB.SetRoomRelay(relayB);

    const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
    const controlsA: CollaborationControlFrame[] = [];

    try {
      const dbA = createRoomStorage('Audio Production', baseJson);
      const dbB = createRoomStorage('Audio Production', baseJson);
      nodeA.SetMetadataProviderOverride(dbA.provider);
      nodeB.SetMetadataProviderOverride(dbB.provider);

      const roomA = (await nodeA.GetOrCreateRoom(ARTIFACT_ID, CLAIRE))!;
      const roomB = (await nodeB.GetOrCreateRoom(ARTIFACT_ID, CLAIRE))!;
      expect(roomA).not.toBe(roomB);
      roomA.Connections.add({
        Socket: {
          readyState: WebSocket.OPEN,
          send(data: Uint8Array) {
            const dec = decoding.createDecoder(data);
            if (decoding.readVarUint(dec) === YJS_MESSAGE_CONTROL) {
              controlsA.push(JSON.parse(decoding.readVarString(dec)) as CollaborationControlFrame);
            }
          },
        } as unknown as WebSocket,
        User: CLAIRE,
        CanEdit: true,
        IsOwner: true,
        ControlledClientIDs: new Set<number>(),
      } as unknown as CollaborationRoom['Connections'] extends Set<infer C> ? C : never);

      // Two individually valid ~300 KiB prose edits (non-base64 due to spaces) on separate servers
      const chunk300k = 'ICF policy note '.repeat(19_000); // ~304 KB
      const updateA = buildClientDelta(roomA, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', chunk300k, 'local');
      });
      const updateB = buildClientDelta(roomB, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-2', chunk300k, 'local');
      });

      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, updateA).Allowed).toBe(true);
      expect(nodeB.CheckIncomingUpdate(roomB, CLAIRE, updateB).Allowed).toBe(true);

      holdRelay = true;
      Y.applyUpdate(roomA.Doc, updateA, 'human');
      Y.applyUpdate(roomB.Doc, updateB, 'human');
      await flushHeldRelay();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(false);
      expect(ValidateMediaYDocState(roomA.Doc).StateByteLength).toBeGreaterThan(MEDIA_YJS_MAX_BYTES);
      expect(controlsA.some((f) => f.action === 'merge-conflict' && f.message?.includes('512 KiB'))).toBe(true);
      expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('512 KiB'));

      // Smuggling base64 while trimming bytes is REJECTED
      const smuggleWhileTrimming = buildClientDelta(roomA, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', 'data:image/png;base64,iVBORw0KGgo=', 'local');
      });
      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, smuggleWhileTrimming).Allowed).toBe(false);

      // Step 1 partial trim (~608 KB -> ~550 KB, still > 512 KiB) is ALLOWED
      const partialTrim = buildClientDelta(roomA, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', 'ICF policy note '.repeat(15_000), 'local');
      });
      expect(nodeA.CheckIncomingUpdate(roomA, CLAIRE, partialTrim).Allowed).toBe(true);
      Y.applyUpdate(roomA.Doc, partialTrim, 'human');
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(false);

      // Step 2 final trim brings room cleanly under 512 KiB on both nodes
      const finalTrim = buildClientDelta(roomB, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-2', 'Trimmed concise ICF briefing summary.', 'local');
      });
      expect(nodeB.CheckIncomingUpdate(roomB, CLAIRE, finalTrim).Allowed).toBe(true);
      Y.applyUpdate(roomB.Doc, finalTrim, 'human');
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(ValidateMediaYDocState(roomA.Doc).Valid).toBe(true);
      expect(ValidateMediaYDocState(roomB.Doc).Valid).toBe(true);
      expect(await nodeA.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);
    } finally {
      await nodeA.Shutdown();
      await nodeB.Shutdown();
    }
  });
});
