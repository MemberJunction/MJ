import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import WebSocket from 'ws';
import * as mjCore from '@memberjunction/core';
import {
  EntityInfo,
  UserInfo,
  WellKnownUserSource,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
} from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
  PrepareVideoProductionVersionSaveConfig,
  ReconcileVideoProductionArtifactFileLinks,
} from '@memberjunction/core-entities-server';
import {
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  CreateVideoMediaProjectSpec,
  GenerateOrderKeyBetween,
  GenerateOrderKeySequence,
  HasStructuredMediaProject,
  MAX_MEDIA_SUGGESTION_ID_LENGTH,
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
  type RejectedMediaSuggestion,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { BytesToBase64, GetGlobalObjectStore } from '@memberjunction/global';
import {
  ARTIFACT_LIVE_MUTATION_HOOK_KEY,
  ArtifactCollaborationServer,
  YJS_MESSAGE_CONTROL,
  type ArtifactLiveMutationHookResult,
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
    version: { ID: string; VersionNumber: number; Content?: string | null; Configuration?: string | null; UserID?: string },
    options?: { isRestore?: boolean; actorUserId?: string; previousContent?: string },
  ): Promise<{ RejectedSuggestions: RejectedMediaSuggestion[] }> {
    return await this.reconcileOutOfBandVersionIntoRoom(room, version, options);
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
  Configuration?: string | null;
}

function createRoomStorage(
  artifactType: string,
  initialContent: string | null,
  workingState?: string,
  storageOpts?: RoomStorageOptions,
) {
  const versions: Array<{
    ID: string;
    VersionNumber: number;
    Content: string | null;
    Configuration?: string | null;
    __mj_CreatedAt?: string;
  }> = [
    {
      ID: storageOpts?.VersionID ?? 'v1',
      VersionNumber: storageOpts?.VersionNumber ?? 1,
      Content: initialContent,
      ...(storageOpts?.Configuration !== undefined ? { Configuration: storageOpts.Configuration } : {}),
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
      Configuration: null as string | null,
      YjsState: '',
      NewRecord() {},
      async LoadFromData() {
        return true;
      },
      async Save() {
        save(name);
        if (name === 'MJ: Artifact Versions') {
          versions.push({
            ID: this.ID,
            Content: this.Content,
            Configuration: this.Configuration,
            VersionNumber: this.VersionNumber,
          });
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
    initialContent: string | null,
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
    const restoredLegacyContent = buildLegacyVideoJson('ICF restored legacy revision brief');
    const mediaSpec = buildVideoBase();

    // 1. Working state holds Media maps, while newer latest DB version holds legacy VideoGenerationSpec 1.0
    const staleMediaDoc = new Y.Doc();
    expect(WriteMediaProjectToYDoc(staleMediaDoc, mediaSpec)).toBe(true);
    const staleMediaB64 = BytesToBase64(Y.encodeStateAsUpdate(staleMediaDoc));
    staleMediaDoc.destroy();

    const env1 = await openRoom('Video Production', restoredLegacyContent, staleMediaB64, {
      VersionID: 'v2',
      VersionNumber: 2,
      WorkingUpdatedAt: '2026-10-10T09:00:00.000Z',
      VersionCreatedAt: '2026-10-10T10:00:00.000Z',
    });
    expect(env1.room.IsMedia).toBe(false);
    expect(HasStructuredMediaProject(env1.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(restoredLegacyContent);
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

    // Re-migrate forward to Media (persisted cleanly), then test non-restore agent save back to legacy 1.0
    const backToMedia = await server.ApplyServerContentMutation(ARTIFACT_ID, JSON.stringify(mediaSpec), CLAIRE, true);
    expect(backToMedia.Success).toBe(true);
    expect(env2.room.IsMedia).toBe(true);

    const agentSaveLegacy = await server.ApplyServerContentMutation(ARTIFACT_ID, restoredLegacyContent, CLAIRE, true);
    expect(agentSaveLegacy.Success).toBe(true);
    expect(agentSaveLegacy.HadConflict).toBe(false);
    expect(env2.room.IsMedia).toBe(false);
    expect(HasStructuredMediaProject(env2.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(restoredLegacyContent);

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

  it.each(['Media', 'Image Production', 'Audio Production', 'Video Production'])(
    'hydrates empty-Content %s version with non-empty preview/poster/suggestions Configuration cleanly without throwing (F-5)',
    async (artifactType) => {
      const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
      const configWithMetaAndSuggestions = JSON.stringify({
        posterFileId: '44444444-4444-4444-8444-444444444444',
        preview: { status: 'rendered', kind: 'poster' },
        suggestions: [
          {
            SuggestionID: 'sug-icf-1',
            BlockID: 'beat-1',
            Status: 'pending',
            AuthorID: CLAIRE.ID,
            ProposedValue: 'Tighten Q3 civic transit opener',
          },
        ],
      });

      const { room } = await openRoom(artifactType, null, undefined, {
        Configuration: configWithMetaAndSuggestions,
      });
      expect(room.IsMedia).toBe(true);
      expect(HasStructuredMediaProject(room.Doc)).toBe(false);
      expect(room.BaseVersionText).toBe('');
      expect(room.BaseConfiguration).toBe(configWithMetaAndSuggestions);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBe(1);
      expect(logErrorSpy).not.toHaveBeenCalled();

      // Empty client SyncStep2 is allowed on this empty-Content room
      const emptyClient = new Y.Doc();
      const emptyUpdate = Y.encodeStateAsUpdate(emptyClient);
      emptyClient.destroy();
      expect(server.CheckIncomingUpdate(room, CLAIRE, emptyUpdate).Allowed).toBe(true);

      // First valid MediaProjectSpec write initializes the room while preserving restored suggestions
      const initialSpec = artifactType === 'Image Production' ? buildImageBase() : buildAudioBase();
      const initDelta = buildClientDelta(room, (doc) => {
        expect(WriteMediaProjectToYDoc(doc, initialSpec)).toBe(true);
      });
      expect(server.CheckIncomingUpdate(room, CLAIRE, initDelta).Allowed).toBe(true);
      Y.applyUpdate(room.Doc, initDelta, 'human');
      expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(initialSpec);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBe(1);

      // Compaction seeing a newer file-backed version with Content=null and non-empty Configuration ignores Configuration as spec text
      const { versions } = createRoomStorage(artifactType, null, undefined, {
        VersionID: 'ver-file-backed',
        VersionNumber: 2,
        Configuration: JSON.stringify({ posterFileId: '44444444-4444-4444-8444-444444444444' }),
      });
      await server.ReconcileOobVersion(room, versions[0]);
      // Existing structured Media state remains valid and intact (never corrupted by Configuration JSON)
      expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(initialSpec);
    },
  );

  it('upgrades a Video Production room to MediaProjectSpec, compacts with real file-link reconciliation & poster stamping, and rejects unreadable FileIDs (F-2)', async () => {
    const ARTIFACTS_ENTITY_ID = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
    const MP4_ID = '22222222-2222-4222-8222-222222222222';
    const POSTER_ID = '44444444-4444-4444-8444-444444444444';
    const CAPTIONS_ID = '55555555-5555-4555-8555-555555555555';
    const SHEET_ID = '66666666-6666-4666-8666-666666666666';
    const ROUND_SHEET_ID = '67676767-6767-4676-8676-676767676767';
    const STEM_ID = '77777777-7777-4777-8777-777777777777';
    const SNAPSHOT_ID = '88888888-8888-4888-8888-888888888888';
    const GEN_ASSET_ID = '99999999-9999-4999-8999-999999999999';
    const BRAND_ASSET_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const TRACK_FILE_ID = '10101010-1010-4010-8010-101010101010';
    const RENDITION_FILE_ID = '20202020-2020-4020-8020-202020202020';
    const UNREADABLE_SECRET_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';

    const SYSTEM_USER = Object.assign(new UserInfo(), { ID: 'system-user-1', Name: 'System', IsActive: true });
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);

    const readableByClaire = new Set<string>([
      MP4_ID,
      POSTER_ID,
      CAPTIONS_ID,
      SHEET_ID,
      ROUND_SHEET_ID,
      STEM_ID,
      SNAPSHOT_ID,
      GEN_ASSET_ID,
      TRACK_FILE_ID,
      RENDITION_FILE_ID,
    ]);
    const linkedFiles: Array<{ FileID: string; EntityID: string; RecordID: string }> = [];
    const versions: Array<{ ID: string; VersionNumber: number; Content: string; Configuration: string | null }> = [
      {
        ID: '11111111-1111-4111-8111-111111111111',
        VersionNumber: 1,
        Content: buildLegacyVideoJson('ICF Q3 corridor briefing'),
        Configuration: null,
      },
    ];
    let workingState: string | undefined;
    const artifactsEntity = new EntityInfo({ ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' });

    const runView = async (request: RunViewParams, contextUser?: UserInfo) => {
      if (request.EntityName === 'MJ: Artifacts') {
        return { Success: true, Results: [{ ID: ARTIFACT_ID, Type: 'Video Production' }] };
      }
      if (request.EntityName === 'MJ: Artifact Versions') {
        return { Success: true, Results: versions.slice(-1) };
      }
      if (request.EntityName === 'MJ: Artifact Working States') {
        return {
          Success: true,
          Results: workingState ? [{ ID: 'ws-1', ArtifactID: ARTIFACT_ID, YjsState: workingState }] : [],
        };
      }
      if (request.EntityName === 'MJ: File Entity Record Links') {
        return { Success: true, Results: [...linkedFiles] };
      }
      if (request.EntityName === 'MJ: Files') {
        const filter = typeof request.ExtraFilter === 'string' ? request.ExtraFilter : '';
        const matches = Array.from(filter.matchAll(/'([0-9a-fA-F-]{36})'/g)).map((m) => m[1]);
        const allowed =
          contextUser?.ID === SYSTEM_USER.ID
            ? matches
            : matches.filter((id) => readableByClaire.has(id.toUpperCase()));
        return { Success: true, Results: allowed.map((ID) => ({ ID })) };
      }
      return { Success: true, Results: [] };
    };

    const provider: Partial<IMetadataProvider & IRunViewProvider> = {
      EntityByName: (name: string) =>
        name.toLowerCase() === 'mj: artifacts' ? artifactsEntity : undefined,
      RunView: runView as IRunViewProvider['RunView'],
      RunViews: (async (requests: RunViewParams[], contextUser?: UserInfo) =>
        Promise.all(requests.map((r) => runView(r, contextUser)))) as IRunViewProvider['RunViews'],
      GetEntityObject: (async (name: string, contextUser?: UserInfo) => {
        if (name === 'MJ: File Entity Record Links') {
          const linkRecord = {
            FileID: '',
            EntityID: '',
            RecordID: '',
            NewRecord() {},
            LatestResult: { CompleteMessage: '' },
            async Save() {
              linkedFiles.push({ FileID: this.FileID, EntityID: this.EntityID, RecordID: this.RecordID });
              return true;
            },
          };
          return linkRecord;
        }
        return {
          ID: `00000000-0000-4000-8000-00000000000${versions.length + 1}`,
          ArtifactID: ARTIFACT_ID,
          VersionNumber: 0,
          Content: '',
          Configuration: null as string | null,
          YjsState: '',
          LatestResult: { CompleteMessage: '' },
          NewRecord() {},
          async LoadFromData() {
            return true;
          },
          async Save() {
            if (name === 'MJ: Artifact Versions') {
              const prevVersion = versions[versions.length - 1];
              const prep = await PrepareVideoProductionVersionSaveConfig({
                ArtifactID: ARTIFACT_ID,
                RawConfiguration: this.Configuration,
                PreviousConfiguration: prevVersion?.Configuration ?? null,
                Content: this.Content,
                Provider: provider as IMetadataProvider,
                Actor: contextUser ?? CLAIRE,
                IsSystemActor: false,
              });
              if (!prep.Success) {
                this.LatestResult = { CompleteMessage: prep.ErrorMessage ?? 'Permission denied' };
                return false;
              }
              this.Configuration = prep.Configuration;
              const rec = await ReconcileVideoProductionArtifactFileLinks({
                ArtifactID: ARTIFACT_ID,
                CurrentContent: this.Content,
                PreviousContent: prevVersion?.Content ?? null,
                CurrentConfiguration: this.Configuration,
                PreviousConfiguration: prevVersion?.Configuration ?? null,
                Provider: provider as IMetadataProvider,
                Actor: contextUser ?? CLAIRE,
                IsSystemActor: false,
                PreVerifiedAuthorizedFileIDs: prep.DesiredFileIDs,
              });
              if (!rec.Success) {
                this.LatestResult = { CompleteMessage: rec.ErrorMessage ?? 'Reconcile failed' };
                return false;
              }
              versions.push({
                ID: this.ID,
                VersionNumber: this.VersionNumber,
                Content: this.Content,
                Configuration: this.Configuration,
              });
              return true;
            }
            workingState = this.YjsState;
            return true;
          },
        };
      }) as IMetadataProvider['GetEntityObject'],
    };

    server.SetMetadataProviderOverride(provider as IMetadataProvider);
    const room = await server.GetOrCreateRoom(ARTIFACT_ID, CLAIRE);
    expect(room).not.toBeNull();
    expect(room!.IsMedia).toBe(false);

    // 1. Client upgrades the Video Production room to MediaProjectSpec referencing files across all fields
    const upgraded = buildVideoBase();
    upgraded.SourcesById = {
      'gen-bg': {
        SourceID: 'gen-bg',
        Kind: 'file',
        Label: 'Generated plaza backdrop',
        FileID: GEN_ASSET_ID,
        Provenance: 'Generated',
      },
      'brand-logo': {
        SourceID: 'brand-logo',
        Kind: 'brand-asset',
        Label: 'ICF Logo',
        FileID: BRAND_ASSET_ID,
        Provenance: 'BrandKit',
      },
    };
    upgraded.RenditionsById = {
      'ren-16x9': {
        RenditionID: 'ren-16x9',
        FileID: RENDITION_FILE_ID,
        Format: 'mp4',
      },
    };
    upgraded.Video.LineMetaById['line-1'].AudioFileID = STEM_ID;
    upgraded.Video.AudioTracksById['track-sfx'] = {
      TrackID: 'track-sfx',
      OrderKey: GenerateOrderKeyBetween(),
      Kind: 'sfx',
      StartTicks: 1000,
      FileID: TRACK_FILE_ID,
    };
    upgraded.Video.DataSnapshot = {
      FileID: SNAPSHOT_ID,
      AsOf: '2026-10-01T00:00:00.000Z',
      Sources: ['ICF Audit'],
    };
    upgraded.Video.Review = {
      Gates: [],
      Rounds: [{ RoundNumber: 1, ContactSheetFileIDs: { '16:9': [ROUND_SHEET_ID] } }],
    };
    upgraded.Video.OutputManifest = {
      Videos: { '16:9': { Format: '16:9', FileID: MP4_ID } },
      PosterFileID: POSTER_ID,
      CaptionsFileID: CAPTIONS_ID,
      ContactSheetFileIDs: { '16:9': [SHEET_ID] },
      RenderMetadata: { Renderer: 'HyperFrames', RendererVersion: '1.0.0', Seed: 1, Fps: 30, DurationByFormat: {} },
    };

    const upgradeDelta = buildClientDelta(room!, (doc) => {
      expect(WriteMediaProjectToYDoc(doc, upgraded)).toBe(true);
    });
    const upgradeCheck = server.CheckIncomingUpdate(room!, CLAIRE, upgradeDelta);
    expect(upgradeCheck.Allowed).toBe(true);
    expect(upgradeCheck.UpgradedToMedia).toBe(true);
    room!.IsMedia = true;
    Y.applyUpdate(room!.Doc, upgradeDelta, 'human');

    const compactRes = await server.CompactRoomToArtifactVersion(ARTIFACT_ID, CLAIRE);
    expect(compactRes.Saved).toBe(true);
    expect(versions).toHaveLength(2);

    const expectedLinked = [
      GEN_ASSET_ID,
      RENDITION_FILE_ID,
      MP4_ID,
      POSTER_ID,
      CAPTIONS_ID,
      SHEET_ID,
      ROUND_SHEET_ID,
      SNAPSHOT_ID,
      STEM_ID,
      TRACK_FILE_ID,
    ];
    expect(linkedFiles.map((l) => l.FileID)).toEqual(expect.arrayContaining(expectedLinked));
    expect(linkedFiles.map((l) => l.FileID)).not.toContain(BRAND_ASSET_ID);

    const savedCfg = JSON.parse(versions[1].Configuration ?? '{}') as {
      posterFileId?: string;
      managedVideoFileIds?: string[];
    };
    expect(savedCfg.posterFileId).toBe(POSTER_ID);
    expect(savedCfg.managedVideoFileIds).toEqual(expect.arrayContaining(expectedLinked));

    // 2. Client injects an unreadable FileID into the upgraded Media room -> compaction rejects fail-closed
    const secretDelta = buildClientDelta(room!, (doc) => {
      doc.getMap<string>(MEDIA_YJS_MAP_NAMES.AudioTracksById).set(
        'track-secret',
        JSON.stringify({
          TrackID: 'track-secret',
          OrderKey: GenerateOrderKeyBetween(upgraded.Video.AudioTracksById['track-sfx'].OrderKey, null),
          Kind: 'music',
          StartTicks: 0,
          FileID: UNREADABLE_SECRET_ID,
        }),
      );
    });
    const secretCheck = server.CheckIncomingUpdate(room!, CLAIRE, secretDelta);
    expect(secretCheck).toEqual({ Allowed: true });
    Y.applyUpdate(room!.Doc, secretDelta, 'human');

    const rejectedCompact = await server.CompactRoomToArtifactVersion(ARTIFACT_ID, CLAIRE);
    expect(rejectedCompact.Saved).toBe(false);
    expect(versions).toHaveLength(2);
    expect(linkedFiles.map((l) => l.FileID)).not.toContain(UNREADABLE_SECRET_ID);
  });

  it('preserves unsaved collaborator edits and reports conflict on dirty non-restore Media <-> legacy Video transitions across OOB, dry-run, and live mutations (F-1)', async () => {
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

    const mediaBase = buildVideoBase();
    const mediaBaseJson = JSON.stringify(mediaBase);
    const editedNarration = 'Claire Dubois live unsaved Q3 transit update.';
    const legacyIncoming = buildLegacyVideoJson('External producer legacy 1.0 save');

    // === Direction 1: Dirty Media room receiving non-restore legacy 1.0 ===
    // 1a. Out-of-band reconcile keeps Media edit, leaves DirtyVersion=true, broadcasts merge-conflict (no room-reset)
    const mediaOobEnv = await openRoom('Video Production', mediaBaseJson);
    const mediaOobControls = attachControlCollector(mediaOobEnv.room);
    const mediaEditDelta = buildClientDelta(mediaOobEnv.room, (doc) => {
      UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', editedNarration, 'local');
    });
    expect(server.CheckIncomingUpdate(mediaOobEnv.room, CLAIRE, mediaEditDelta).Allowed).toBe(true);
    Y.applyUpdate(mediaOobEnv.room.Doc, mediaEditDelta, 'human');
    mediaOobEnv.room.DirtyVersion = true;

    await server.ReconcileOobVersion(mediaOobEnv.room, {
      ID: 'v2-legacy-oob',
      VersionNumber: 2,
      Content: legacyIncoming,
    });
    expect(mediaOobEnv.room.IsMedia).toBe(true);
    expect(mediaOobEnv.room.DirtyVersion).toBe(true);
    expect(HasStructuredMediaProject(mediaOobEnv.room.Doc)).toBe(true);
    expect(mediaOobEnv.room.Doc.getText('content').length).toBe(0);
    const afterMediaOob = ReadMediaProjectFromYDoc(mediaOobEnv.room.Doc);
    expect(afterMediaOob?.MediaKind === 'video' ? afterMediaOob.Video.NarrationLinesById['line-1'] : '').toBe(
      editedNarration,
    );
    expect(mediaOobControls.some((f) => f.action === 'merge-conflict' && f.rejectedHunkCount === 1)).toBe(true);
    expect(mediaOobControls.some((f) => f.action === 'room-reset')).toBe(false);

    // 1b. Dry-run + saveVersion=false + saveVersion=true (with previousContent AND omitted previousContent)
    await server.Shutdown();
    server = new MediaRoomServer();
    const mediaMutEnv = await openRoom('Video Production', mediaBaseJson);
    const mediaMutControls = attachControlCollector(mediaMutEnv.room);
    const mediaMutDelta = buildClientDelta(mediaMutEnv.room, (doc) => {
      UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', editedNarration, 'local');
    });
    expect(server.CheckIncomingUpdate(mediaMutEnv.room, CLAIRE, mediaMutDelta).Allowed).toBe(true);
    Y.applyUpdate(mediaMutEnv.room.Doc, mediaMutDelta, 'human');
    mediaMutEnv.room.DirtyVersion = true;

    const mediaDryRun = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      legacyIncoming,
      CLAIRE,
      false,
      mediaBaseJson,
      { dryRun: true },
    );
    expect(mediaDryRun.Success).toBe(true);
    expect(mediaDryRun.HadConflict).toBe(true);
    expect(mediaDryRun.RejectedAgentHunks?.length).toBe(1);
    const parsedDryMedia = ParseMediaProjectContent(mediaDryRun.MergedContent);
    expect(parsedDryMedia?.MediaKind === 'video' ? parsedDryMedia.Video.NarrationLinesById['line-1'] : '').toBe(
      editedNarration,
    );

    const mediaUnsavedMut = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      legacyIncoming,
      CLAIRE,
      false,
      mediaBaseJson,
    );
    expect(mediaUnsavedMut.Success).toBe(true);
    expect(mediaUnsavedMut.HadConflict).toBe(true);
    expect(mediaUnsavedMut.RejectedAgentHunks?.length).toBe(1);
    expect(mediaMutEnv.room.IsMedia).toBe(true);
    expect(mediaMutEnv.room.DirtyVersion).toBe(true);

    // Omitting previousContent on a dirty Media room still detects dirty state against BaseVersionText
    const mediaNoPrevMut = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      legacyIncoming,
      CLAIRE,
      false,
    );
    expect(mediaNoPrevMut.Success).toBe(true);
    expect(mediaNoPrevMut.HadConflict).toBe(true);
    expect(mediaNoPrevMut.RejectedAgentHunks?.length).toBe(1);
    expect(mediaMutEnv.room.IsMedia).toBe(true);
    expect(mediaMutEnv.room.DirtyVersion).toBe(true);

    // saveVersion=true preserves collaborator's edit in BOTH the room and the saved version
    mediaMutControls.length = 0;
    const mediaSaveMut = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      legacyIncoming,
      CLAIRE,
      true,
      mediaBaseJson,
    );
    expect(mediaSaveMut.Success).toBe(true);
    expect(mediaSaveMut.HadConflict).toBe(true);
    expect(mediaSaveMut.RejectedAgentHunks?.length).toBe(1);
    expect(mediaMutEnv.room.IsMedia).toBe(true);
    expect(mediaMutEnv.versions).toHaveLength(2);
    const liveAfterSave = ReadMediaProjectFromYDoc(mediaMutEnv.room.Doc);
    const savedAfterSave = ParseMediaProjectContent(mediaMutEnv.versions[1].Content);
    expect(liveAfterSave?.MediaKind === 'video' ? liveAfterSave.Video.NarrationLinesById['line-1'] : '').toBe(
      editedNarration,
    );
    expect(savedAfterSave?.MediaKind === 'video' ? savedAfterSave.Video.NarrationLinesById['line-1'] : '').toBe(
      editedNarration,
    );
    expect(mediaMutControls.some((f) => f.action === 'merge-conflict' && f.rejectedHunkCount === 1)).toBe(true);
    expect(mediaMutControls.some((f) => f.action === 'room-reset')).toBe(false);

    // === Direction 2: Dirty legacy 1.0 room receiving non-restore MediaProjectSpec ===
    const legacyBase = buildLegacyVideoJson('ICF original legacy brief');
    const legacyEdited = buildLegacyVideoJson('Claire Dubois unsaved legacy edit');
    const mediaIncomingJson = JSON.stringify(mediaBase);

    // 2a. Out-of-band reconcile keeps legacy edit, leaves DirtyVersion=true, broadcasts merge-conflict (no room-reset)
    await server.Shutdown();
    server = new MediaRoomServer();
    const legacyOobEnv = await openRoom('Video Production', legacyBase);
    const legacyOobControls = attachControlCollector(legacyOobEnv.room);
    const legacyEditDelta = buildClientDelta(legacyOobEnv.room, (doc) => {
      const yText = doc.getText('content');
      yText.delete(0, yText.length);
      yText.insert(0, legacyEdited);
    });
    expect(server.CheckIncomingUpdate(legacyOobEnv.room, CLAIRE, legacyEditDelta).Allowed).toBe(true);
    Y.applyUpdate(legacyOobEnv.room.Doc, legacyEditDelta, 'human');
    legacyOobEnv.room.DirtyVersion = true;

    await server.ReconcileOobVersion(legacyOobEnv.room, {
      ID: 'v2-media-oob',
      VersionNumber: 2,
      Content: mediaIncomingJson,
    });
    expect(legacyOobEnv.room.IsMedia).toBe(false);
    expect(legacyOobEnv.room.DirtyVersion).toBe(true);
    expect(HasStructuredMediaProject(legacyOobEnv.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyEdited);
    expect(legacyOobControls.some((f) => f.action === 'merge-conflict' && f.rejectedHunkCount === 1)).toBe(true);
    expect(legacyOobControls.some((f) => f.action === 'room-reset')).toBe(false);

    // 2b. Dry-run + saveVersion=false + saveVersion=true on dirty legacy room
    await server.Shutdown();
    server = new MediaRoomServer();
    const legacyMutEnv = await openRoom('Video Production', legacyBase);
    const legacyMutControls = attachControlCollector(legacyMutEnv.room);
    const legacyMutDelta = buildClientDelta(legacyMutEnv.room, (doc) => {
      const yText = doc.getText('content');
      yText.delete(0, yText.length);
      yText.insert(0, legacyEdited);
    });
    expect(server.CheckIncomingUpdate(legacyMutEnv.room, CLAIRE, legacyMutDelta).Allowed).toBe(true);
    Y.applyUpdate(legacyMutEnv.room.Doc, legacyMutDelta, 'human');
    legacyMutEnv.room.DirtyVersion = true;

    const legacyDryRun = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      mediaIncomingJson,
      CLAIRE,
      false,
      legacyBase,
      { dryRun: true },
    );
    expect(legacyDryRun.Success).toBe(true);
    expect(legacyDryRun.HadConflict).toBe(true);
    expect(legacyDryRun.RejectedAgentHunks?.length).toBe(1);
    expect(legacyDryRun.MergedContent).toBe(legacyEdited);

    const legacyUnsavedMut = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      mediaIncomingJson,
      CLAIRE,
      false,
      legacyBase,
    );
    expect(legacyUnsavedMut.Success).toBe(true);
    expect(legacyUnsavedMut.HadConflict).toBe(true);
    expect(legacyUnsavedMut.RejectedAgentHunks?.length).toBe(1);
    expect(legacyMutEnv.room.IsMedia).toBe(false);
    expect(legacyMutEnv.room.DirtyVersion).toBe(true);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyEdited);

    legacyMutControls.length = 0;
    const legacySaveMut = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      mediaIncomingJson,
      CLAIRE,
      true,
      legacyBase,
    );
    expect(legacySaveMut.Success).toBe(true);
    expect(legacySaveMut.HadConflict).toBe(true);
    expect(legacySaveMut.RejectedAgentHunks?.length).toBe(1);
    expect(legacyMutEnv.room.IsMedia).toBe(false);
    expect(HasStructuredMediaProject(legacyMutEnv.room.Doc)).toBe(false);
    expect(legacyMutEnv.versions).toHaveLength(2);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyEdited);
    expect(legacyMutEnv.versions[1].Content).toBe(legacyEdited);
    expect(legacyMutControls.some((f) => f.action === 'merge-conflict' && f.rejectedHunkCount === 1)).toBe(true);
    expect(legacyMutControls.some((f) => f.action === 'room-reset')).toBe(false);
  });

  it('preserves Media/legacy room mode and CRDT invariants when an OOB format transition or Media update is rejected by active locks (F-1)', async () => {
    const lockedDeckConfig = JSON.stringify({
      SchemaVersion: '1.0',
      DeckID: 'deck-lock-test',
      Title: 'ICF Locked Deck Config',
      AspectRatio: '16:9',
      Theme: {
        ThemeID: 'icf-default',
        Name: 'ICF Default',
        PrimaryColor: '#1e3a8a',
        AccentColor: '#0f766e',
        BackgroundColor: '#ffffff',
        SurfaceColor: '#f8fafc',
        TextPrimaryColor: '#111827',
        TextSecondaryColor: '#4b5563',
        BorderColor: '#e2e8f0',
        HeadingFontFamily: 'Georgia, serif',
        BodyFontFamily: 'Inter, sans-serif',
        MonospaceFontFamily: 'JetBrains Mono, monospace',
      },
      Slides: [
        {
          SlideID: 'slide-1',
          Layout: 'Title',
          Title: 'ICF Locked Slide',
          Regions: [],
          Locked: true,
          LockedByUserID: CLAIRE.ID,
          AllowEditors: false,
        },
      ],
    });
    const mediaBase = buildVideoBase();
    const mediaBaseJson = JSON.stringify(mediaBase);
    const mediaIncoming = structuredClone(mediaBase);
    mediaIncoming.Video.NarrationLinesById['line-1'] = 'Non-owner attempted OOB Media overwrite.';
    const mediaIncomingJson = JSON.stringify(mediaIncoming);
    const legacyBase = buildLegacyVideoJson('ICF locked legacy brief');
    const nonOwnerId = 'marc-laurent-editor';

    // 1. Clean Media room with locked Configuration rejects non-owner OOB legacy downgrade without flipping IsMedia or corrupting maps
    const envMedia = await openRoom('Video Production', mediaBaseJson, undefined, {
      Configuration: lockedDeckConfig,
    });
    envMedia.room.ArtifactOwnerUserID = CLAIRE.ID;
    await server.ReconcileOobVersion(
      envMedia.room,
      { ID: 'v2-oob-legacy-locked', VersionNumber: 2, Content: legacyBase, Configuration: null, UserID: nonOwnerId },
      { actorUserId: nonOwnerId },
    );
    expect(envMedia.room.IsMedia).toBe(true);
    expect(envMedia.room.DirtyVersion).toBe(true);
    expect(envMedia.room.PreserveLiveConfiguration).toBe(true);
    expect(HasStructuredMediaProject(envMedia.room.Doc)).toBe(true);
    expect(envMedia.room.Doc.getText('content').length).toBe(0);
    expect(ReadMediaProjectFromYDoc(envMedia.room.Doc)).toEqual(mediaBase);

    // 2. Clean legacy room with locked Configuration rejects non-owner OOB Media upgrade without leaving Media maps behind
    await server.Shutdown();
    server = new MediaRoomServer();
    const envLegacy = await openRoom('Video Production', legacyBase, undefined, {
      Configuration: lockedDeckConfig,
    });
    envLegacy.room.ArtifactOwnerUserID = CLAIRE.ID;
    await server.ReconcileOobVersion(
      envLegacy.room,
      { ID: 'v2-oob-media-locked', VersionNumber: 2, Content: mediaBaseJson, Configuration: null, UserID: nonOwnerId },
      { actorUserId: nonOwnerId },
    );
    expect(envLegacy.room.IsMedia).toBe(false);
    expect(envLegacy.room.DirtyVersion).toBe(true);
    expect(envLegacy.room.PreserveLiveConfiguration).toBe(true);
    expect(HasStructuredMediaProject(envLegacy.room.Doc)).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyBase);

    // 3. Clean Media room with locked Configuration rejects non-owner OOB Media->Media update and rolls back Media maps cleanly
    await server.Shutdown();
    server = new MediaRoomServer();
    const envMediaRollback = await openRoom('Video Production', mediaBaseJson, undefined, {
      Configuration: lockedDeckConfig,
    });
    envMediaRollback.room.ArtifactOwnerUserID = CLAIRE.ID;
    await server.ReconcileOobVersion(
      envMediaRollback.room,
      { ID: 'v2-oob-media-same-locked', VersionNumber: 2, Content: mediaIncomingJson, Configuration: null, UserID: nonOwnerId },
      { actorUserId: nonOwnerId },
    );
    expect(envMediaRollback.room.IsMedia).toBe(true);
    expect(envMediaRollback.room.DirtyVersion).toBe(true);
    expect(envMediaRollback.room.PreserveLiveConfiguration).toBe(true);
    expect(HasStructuredMediaProject(envMediaRollback.room.Doc)).toBe(true);
    expect(envMediaRollback.room.Doc.getText('content').length).toBe(0);
    expect(ReadMediaProjectFromYDoc(envMediaRollback.room.Doc)).toEqual(mediaBase);
  });

  describe('Media suggestion probe validation across live hook, OOB reconcile, and hydrate (F-1)', () => {
    type LiveMutationHookFn = (evt: {
      artifactId: string;
      alphaId: string;
      versionId?: string;
      versionNumber?: number;
      previousContent?: string;
      updatedContent: string;
      configurationPatch?: { suggestions?: Array<Record<string, unknown>> };
      tool: string;
      contextUser?: UserInfo;
      deferCommit?: boolean;
    }) => Promise<ArtifactLiveMutationHookResult | void>;

    function getRegisteredLiveHook(): LiveMutationHookFn {
      const store = GetGlobalObjectStore();
      const hook = store?.[ARTIFACT_LIVE_MUTATION_HOOK_KEY] as LiveMutationHookFn | undefined;
      if (typeof hook !== 'function') {
        throw new Error('Expected ArtifactCollaborationServer live mutation hook to be registered.');
      }
      return hook;
    }

    function makeValidSuggestion(id = 'sug-valid-icf'): Record<string, unknown> {
      return {
        SuggestionID: id,
        Domain: 'audio',
        BlockID: 'beat-1',
        ProposedValue: 'Tighten ICF regional mobility opener for Q3 directors.',
        Status: 'Pending',
        AuthorID: CLAIRE.ID,
      };
    }

    function makeSvgSuggestion(id = 'sug-svg'): Record<string, unknown> {
      return {
        SuggestionID: id,
        Domain: 'audio',
        BlockID: 'beat-1',
        ProposedValue: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',
        Status: 'Pending',
        AuthorID: CLAIRE.ID,
      };
    }

    function makeWordTimingsSuggestion(id = 'sug-word-timings'): Record<string, unknown> {
      return {
        SuggestionID: id,
        Domain: 'audio',
        BlockID: 'beat-1',
        ProposedValue: 'Refine Q3 transit headline pacing.',
        WordTimings: [
          { word: 'Refine', start: 0, end: 0.25 },
          { word: 'Q3', start: 0.25, end: 0.5 },
        ],
        Status: 'Pending',
        AuthorID: CLAIRE.ID,
      };
    }

    function makeOverCapSuggestions(): Array<Record<string, unknown>> {
      const tenKbBody = 'ICF regional transit benchmark summary. '.repeat(252); // ~10,080 bytes each -> ~609 KB total
      return Array.from({ length: 60 }, (_, idx) => ({
        SuggestionID: `sug-cap-${String(idx + 1).padStart(2, '0')}`,
        Domain: 'audio',
        BlockID: 'beat-1',
        ProposedValue: tenKbBody,
        Status: 'Pending',
        AuthorID: CLAIRE.ID,
      }));
    }

    async function assertClientEditAndFlushSucceed(room: CollaborationRoom, nextLineText: string): Promise<void> {
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);
      const editDelta = buildClientDelta(room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', nextLineText);
      });
      const check = server.CheckIncomingUpdate(room, CLAIRE, editDelta);
      expect(check.Allowed).toBe(true);
      Y.applyUpdate(room.Doc, editDelta, 'human');
      expect(ReadMediaProjectFromYDoc(room.Doc)?.MediaKind).toBe('audio');
      const spec = ReadMediaProjectFromYDoc(room.Doc) as AudioMediaProjectSpec;
      expect(spec.Audio.NarrationLinesById['line-1']).toBe(nextLineText);
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);
      expect(await server.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);
    }

    it.each([
      {
        label: 'SVG payload',
        makeSuggestions: () => [makeValidSuggestion(), makeSvgSuggestion()],
        expectedRejectedIds: ['sug-svg'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: 'WordTimings array',
        makeSuggestions: () => [makeValidSuggestion(), makeWordTimingsSuggestion()],
        expectedRejectedIds: ['sug-word-timings'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: '60 x 10 KB over-512-KiB batch',
        makeSuggestions: () => makeOverCapSuggestions(),
        expectedRejectedIds: null,
        expectedKeptId: 'sug-cap-01',
      },
    ])(
      'drops offending $label via non-deferred live hook, logs reason, reports rejections, and keeps room editable & flushable',
      async ({ makeSuggestions, expectedRejectedIds, expectedKeptId }) => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
        const base = buildAudioBase();
        const baseJson = JSON.stringify(base);
        const { room } = await openRoom('Audio Production', baseJson);
        const liveHook = getRegisteredLiveHook();

        const suggestions = makeSuggestions();
        const hookRes = await liveHook({
          artifactId: ARTIFACT_ID,
          alphaId: 'A',
          previousContent: baseJson,
          updatedContent: baseJson,
          configurationPatch: { suggestions },
          tool: 'propose_suggestion',
          contextUser: CLAIRE,
          deferCommit: false,
        });

        expect(hookRes).toBeTruthy();
        expect(hookRes?.rejectedSuggestionsCount).toBeGreaterThan(0);
        expect(hookRes?.rejectedSuggestions?.length).toBe(hookRes?.rejectedSuggestionsCount);
        if (expectedRejectedIds) {
          expect(hookRes?.rejectedSuggestions?.map((r) => r.SuggestionID)).toEqual(expectedRejectedIds);
          for (const badId of expectedRejectedIds) {
            expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();

        await assertClientEditAndFlushSucceed(room, 'Claire Dubois verified post-live-hook narration edit.');
      },
    );

    it('reports applied=false on non-deferred and deferred live hooks when a pure suggestion mutation contains only invalid Media suggestions', async () => {
      const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
      const base = buildAudioBase();
      const baseJson = JSON.stringify(base);
      const { room } = await openRoom('Audio Production', baseJson);
      const liveHook = getRegisteredLiveHook();

      const nonDeferred = await liveHook({
        artifactId: ARTIFACT_ID,
        alphaId: 'A',
        previousContent: baseJson,
        updatedContent: baseJson,
        configurationPatch: { suggestions: [makeSvgSuggestion()] },
        tool: 'propose_suggestion',
        contextUser: CLAIRE,
        deferCommit: false,
      });
      expect(nonDeferred?.applied).toBe(false);
      expect(nonDeferred?.rejectedSuggestionsCount).toBe(1);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBe(0);

      const deferredPreview = await liveHook({
        artifactId: ARTIFACT_ID,
        alphaId: 'A',
        previousContent: baseJson,
        updatedContent: baseJson,
        configurationPatch: { suggestions: [makeWordTimingsSuggestion()] },
        tool: 'propose_suggestion',
        contextUser: CLAIRE,
        deferCommit: true,
      });
      expect(deferredPreview?.rejectedSuggestionsCount).toBe(1);
      const deferredCommit = await deferredPreview?.commit?.({ versionId: 'ver-2-wt', versionNumber: 2 });
      expect(deferredCommit?.applied).toBe(false);
      expect(deferredCommit?.rejectedSuggestionsCount).toBe(1);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBe(0);
      expect(logErrorSpy).toHaveBeenCalled();

      await assertClientEditAndFlushSucceed(room, 'Claire Dubois verified pure-rejection room edit.');
    });

    it.each([
      {
        label: 'SVG payload',
        makeSuggestions: () => [makeValidSuggestion(), makeSvgSuggestion()],
        expectedRejectedIds: ['sug-svg'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: 'WordTimings array',
        makeSuggestions: () => [makeValidSuggestion(), makeWordTimingsSuggestion()],
        expectedRejectedIds: ['sug-word-timings'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: '60 x 10 KB over-512-KiB batch',
        makeSuggestions: () => makeOverCapSuggestions(),
        expectedRejectedIds: null,
        expectedKeptId: 'sug-cap-01',
      },
    ])(
      'drops offending $label via deferred live hook preview + commit and keeps room editable & flushable',
      async ({ makeSuggestions, expectedRejectedIds, expectedKeptId }) => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
        const base = buildAudioBase();
        const baseJson = JSON.stringify(base);
        const { room } = await openRoom('Audio Production', baseJson);
        const liveHook = getRegisteredLiveHook();

        const suggestions = makeSuggestions();
        const preview = await liveHook({
          artifactId: ARTIFACT_ID,
          alphaId: 'A',
          previousContent: baseJson,
          updatedContent: baseJson,
          configurationPatch: { suggestions },
          tool: 'propose_suggestion',
          contextUser: CLAIRE,
          deferCommit: true,
        });
        expect(preview?.rejectedSuggestionsCount).toBeGreaterThan(0);
        // Preview must never mutate the live room before commit
        expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBe(0);

        const commitRes = await preview?.commit?.({ versionId: 'ver-2-deferred', versionNumber: 2 });
        expect(commitRes?.applied).toBe(true);
        expect(commitRes?.rejectedSuggestionsCount).toBeGreaterThan(0);
        if (expectedRejectedIds) {
          expect(commitRes?.rejectedSuggestions?.map((r) => r.SuggestionID)).toEqual(expectedRejectedIds);
          for (const badId of expectedRejectedIds) {
            expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();

        await assertClientEditAndFlushSucceed(room, 'Claire Dubois verified post-deferred-commit narration edit.');
      },
    );

    it('validates Media suggestions on deferred commit fast-path when room already matches persisted BaseVersionID', async () => {
      const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
      const base = buildAudioBase();
      const baseJson = JSON.stringify(base);
      const { room } = await openRoom('Audio Production', baseJson);
      const liveHook = getRegisteredLiveHook();

      const preview = await liveHook({
        artifactId: ARTIFACT_ID,
        alphaId: 'A',
        previousContent: baseJson,
        updatedContent: baseJson,
        configurationPatch: { suggestions: [makeValidSuggestion(), makeSvgSuggestion(), makeWordTimingsSuggestion()] },
        tool: 'propose_suggestion',
        contextUser: CLAIRE,
        deferCommit: true,
      });
      expect(preview?.rejectedSuggestionsCount).toBe(2);

      // Commit with room.BaseVersionID triggers the fast-path branch in commit()
      const commitRes = await preview?.commit?.({
        versionId: room.BaseVersionID ?? 'v1',
        versionNumber: room.BaseVersionNumber,
      });
      expect(commitRes?.applied).toBe(true);
      expect(commitRes?.rejectedSuggestionsCount).toBe(2);
      expect(commitRes?.rejectedSuggestions?.map((r) => r.SuggestionID)).toEqual(['sug-svg', 'sug-word-timings']);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has('sug-valid-icf')).toBe(true);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has('sug-svg')).toBe(false);
      expect(room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has('sug-word-timings')).toBe(false);
      expect(logErrorSpy).toHaveBeenCalled();

      await assertClientEditAndFlushSucceed(room, 'Claire Dubois verified post-fast-path-commit edit.');
    });

    it.each([
      {
        label: 'SVG payload',
        makeSuggestions: () => [makeValidSuggestion(), makeSvgSuggestion()],
        expectedRejectedIds: ['sug-svg'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: 'WordTimings array',
        makeSuggestions: () => [makeValidSuggestion(), makeWordTimingsSuggestion()],
        expectedRejectedIds: ['sug-word-timings'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: '60 x 10 KB over-512-KiB batch',
        makeSuggestions: () => makeOverCapSuggestions(),
        expectedRejectedIds: null,
        expectedKeptId: 'sug-cap-01',
      },
    ])(
      'drops offending $label via out-of-band reconcile (3-way merge and restore) and keeps room editable & flushable',
      async ({ makeSuggestions, expectedRejectedIds, expectedKeptId }) => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
        const base = buildAudioBase();
        const baseJson = JSON.stringify(base);
        const suggestions = makeSuggestions();

        // 1. Out-of-band 3-way merge (dirty live room + incoming OOB version 2 with suggestions)
        const mergeEnv = await openRoom('Audio Production', baseJson);
        const liveEditDelta = buildClientDelta(mergeEnv.room, (doc) => {
          UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', 'Live collaborator beat-1 edit.');
        });
        expect(server.CheckIncomingUpdate(mergeEnv.room, CLAIRE, liveEditDelta).Allowed).toBe(true);
        Y.applyUpdate(mergeEnv.room.Doc, liveEditDelta, 'human');

        const incomingMergeSpec = structuredClone(base);
        incomingMergeSpec.Audio.NarrationLinesById['line-2'] = 'OOB version 2 update to beat-2.';
        const mergeRes = await server.ReconcileOobVersion(mergeEnv.room, {
          ID: 'ver-2-oob-merge',
          VersionNumber: 2,
          Content: JSON.stringify(incomingMergeSpec),
          Configuration: JSON.stringify({ suggestions }),
          UserID: CLAIRE.ID,
        });
        expect(mergeRes.RejectedSuggestions.length).toBeGreaterThan(0);
        if (expectedRejectedIds) {
          expect(mergeRes.RejectedSuggestions.map((r) => r.SuggestionID)).toEqual(expectedRejectedIds);
          for (const badId of expectedRejectedIds) {
            expect(mergeEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(mergeEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(mergeEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(mergeEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();
        await assertClientEditAndFlushSucceed(mergeEnv.room, 'Claire Dubois verified post-OOB-merge edit.');

        // 2. Out-of-band restore (isRestore: true with Configuration.suggestions)
        await server.Shutdown();
        server = new MediaRoomServer();
        logErrorSpy.mockClear();
        const restoreEnv = await openRoom('Audio Production', baseJson);
        const restoreRes = await server.ReconcileOobVersion(
          restoreEnv.room,
          {
            ID: 'ver-2-oob-restore',
            VersionNumber: 2,
            Content: baseJson,
            Configuration: JSON.stringify({ suggestions }),
            UserID: CLAIRE.ID,
          },
          { isRestore: true, actorUserId: CLAIRE.ID },
        );
        expect(restoreRes.RejectedSuggestions.length).toBeGreaterThan(0);
        if (expectedRejectedIds) {
          expect(restoreRes.RejectedSuggestions.map((r) => r.SuggestionID)).toEqual(expectedRejectedIds);
          for (const badId of expectedRejectedIds) {
            expect(restoreEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(restoreEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(restoreEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(restoreEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();
        await assertClientEditAndFlushSucceed(restoreEnv.room, 'Claire Dubois verified post-OOB-restore edit.');
      },
    );

    it.each([
      {
        label: 'SVG payload',
        makeSuggestions: () => [makeValidSuggestion(), makeSvgSuggestion()],
        expectedRejectedIds: ['sug-svg'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: 'WordTimings array',
        makeSuggestions: () => [makeValidSuggestion(), makeWordTimingsSuggestion()],
        expectedRejectedIds: ['sug-word-timings'],
        expectedKeptId: 'sug-valid-icf',
      },
      {
        label: '60 x 10 KB over-512-KiB batch',
        makeSuggestions: () => makeOverCapSuggestions(),
        expectedRejectedIds: null,
        expectedKeptId: 'sug-cap-01',
      },
    ])(
      'drops offending $label during hydrate (cold seedDoc, working-state merge, and same-version sync) and keeps room editable & flushable',
      async ({ makeSuggestions, expectedRejectedIds, expectedKeptId }) => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
        const base = buildAudioBase();
        const baseJson = JSON.stringify(base);
        const suggestions = makeSuggestions();

        // 1. Cold-open hydrate seedDoc (no persisted working state)
        const coldEnv = await openRoom('Audio Production', baseJson, undefined, {
          Configuration: JSON.stringify({ suggestions }),
        });
        if (expectedRejectedIds) {
          for (const badId of expectedRejectedIds) {
            expect(coldEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(coldEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(coldEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(coldEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();
        await assertClientEditAndFlushSucceed(coldEnv.room, 'Claire Dubois verified post-cold-hydrate edit.');

        // 2. Working-state hydrate with newer DB version carrying offending suggestions
        const checkpointDoc = new Y.Doc();
        expect(WriteMediaProjectToYDoc(checkpointDoc, base)).toBe(true);
        const checkpointB64 = BytesToBase64(Y.encodeStateAsUpdate(checkpointDoc));
        checkpointDoc.destroy();

        const newerSpec = structuredClone(base);
        newerSpec.Audio.NarrationLinesById['line-2'] = 'Newer version 2 narration saved before hydrate.';
        await server.Shutdown();
        server = new MediaRoomServer();
        logErrorSpy.mockClear();
        const mergeHydrateEnv = await openRoom('Audio Production', JSON.stringify(newerSpec), checkpointB64, {
          VersionID: 'ver-2-hydrate-merge',
          VersionNumber: 2,
          WorkingUpdatedAt: '2026-10-10T09:05:00.000Z',
          VersionCreatedAt: '2026-10-10T09:10:00.000Z',
          Configuration: JSON.stringify({ suggestions }),
        });
        if (expectedRejectedIds) {
          for (const badId of expectedRejectedIds) {
            expect(mergeHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(mergeHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(mergeHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(mergeHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();
        await assertClientEditAndFlushSucceed(mergeHydrateEnv.room, 'Claire Dubois verified post-hydrate-merge edit.');

        // 3. Working-state hydrate at same version (empty suggestions map syncing from DB Configuration)
        await server.Shutdown();
        server = new MediaRoomServer();
        logErrorSpy.mockClear();
        const syncHydrateEnv = await openRoom('Audio Production', baseJson, checkpointB64, {
          VersionID: 'v1',
          VersionNumber: 1,
          WorkingUpdatedAt: '2026-10-10T09:15:00.000Z',
          VersionCreatedAt: '2026-10-10T09:00:00.000Z',
          Configuration: JSON.stringify({ suggestions }),
        });
        if (expectedRejectedIds) {
          for (const badId of expectedRejectedIds) {
            expect(syncHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(badId)).toBe(false);
          }
        } else {
          expect(syncHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeLessThan(60);
          expect(syncHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBeGreaterThan(45);
        }
        expect(syncHydrateEnv.room.Doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).has(expectedKeptId)).toBe(true);
        expect(logErrorSpy).toHaveBeenCalled();
        await assertClientEditAndFlushSucceed(syncHydrateEnv.room, 'Claire Dubois verified post-hydrate-sync edit.');
      },
    );

    it('does not charge legacy VideoGenerationSpec 1.0 text bytes against Media suggestion budget while keeping HTML/WordTimings/512 KiB suggestion checks (F-1)', async () => {
      const legacyBaseObj = JSON.parse(buildLegacyVideoJson('ICF legacy over-cap video')) as Record<string, unknown>;
      legacyBaseObj['OutputManifest'] = {
        Videos: { '16:9': { Format: '16:9', InlineBase64: 'B'.repeat(650_000) } },
      };
      const legacyOverCapJson = JSON.stringify(legacyBaseObj);
      expect(Buffer.byteLength(legacyOverCapJson, 'utf8')).toBeGreaterThan(MEDIA_YJS_MAX_BYTES);

      // 1. Cold artifact (no live room) with legacy 1.0 Content > 512 KiB
      const coldResult = server.ValidateMediaSuggestionsForArtifact(
        ARTIFACT_ID,
        [makeValidSuggestion('sug-legacy-cold'), makeSvgSuggestion('sug-legacy-svg'), makeWordTimingsSuggestion('sug-legacy-wt')],
        { fallbackContent: legacyOverCapJson, replace: true },
      );
      expect(coldResult.AcceptedSuggestions).toHaveLength(1);
      expect((coldResult.AcceptedSuggestions[0] as { SuggestionID?: string }).SuggestionID).toBe('sug-legacy-cold');
      expect(coldResult.RejectedSuggestions.map((r) => r.SuggestionID)).toEqual(['sug-legacy-svg', 'sug-legacy-wt']);

      // Over-512-KiB suggestion batch itself is still capped on cold legacy 1.0 artifact
      const coldCapResult = server.ValidateMediaSuggestionsForArtifact(
        ARTIFACT_ID,
        makeOverCapSuggestions(),
        { fallbackContent: legacyOverCapJson, replace: true },
      );
      expect(coldCapResult.AcceptedSuggestions.length).toBeGreaterThan(45);
      expect(coldCapResult.AcceptedSuggestions.length).toBeLessThan(60);
      expect(coldCapResult.RejectedSuggestions.length).toBe(60 - coldCapResult.AcceptedSuggestions.length);

      // 2. Live non-Media room (IsMedia === false, legacy 1.0 > 512 KiB in Y.Text('content'))
      const liveLegacyEnv = await openRoom('Video Production', legacyOverCapJson);
      expect(liveLegacyEnv.room.IsMedia).toBe(false);
      const liveResult = server.ValidateMediaSuggestionsForArtifact(
        ARTIFACT_ID,
        [makeValidSuggestion('sug-legacy-live'), makeSvgSuggestion('sug-legacy-live-svg')],
        { fallbackContent: legacyOverCapJson, replace: true },
      );
      expect(liveResult.AcceptedSuggestions).toHaveLength(1);
      expect((liveResult.AcceptedSuggestions[0] as { SuggestionID?: string }).SuggestionID).toBe('sug-legacy-live');
      expect(liveResult.RejectedSuggestions.map((r) => r.SuggestionID)).toEqual(['sug-legacy-live-svg']);
    });
  });

  describe('Y.Text attribute smuggling guard and recovery (F-1)', () => {
    it('rejects binary, base64, and HTML Y.Text attributes on narrationLinesById and root content via CheckIncomingUpdate while permitting attribute-removal recovery', async () => {
      const base = buildAudioBase();
      const baseJson = JSON.stringify(base);
      const { room } = await openRoom('Audio Production', baseJson);
      expect(room.IsMedia).toBe(true);

      // 1. Binary 500 KB, base64 data URI, and HTML/SVG attributes on narrationLinesById.get('line-1') are ALL rejected
      const narrationCases: Array<{ label: string; key: string; val: unknown }> = [
        { label: '500 KB binary Uint8Array', key: 'x', val: new Uint8Array(500_000) },
        { label: 'base64 data URI', key: 'img', val: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' },
        { label: 'HTML/SVG script', key: 'svg', val: '<svg><script>alert(1)</script></svg>' },
      ];
      for (const c of narrationCases) {
        const badDelta = buildClientDelta(room, (doc) => {
          doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!.setAttribute(c.key, c.val);
        });
        const check = server.CheckIncomingUpdate(room, CLAIRE, badDelta);
        expect(check.Allowed, `narration attribute (${c.label}) must be rejected`).toBe(false);
      }

      // 2. Binary, base64, and HTML attributes on root Y.Text('content') are ALL rejected
      const contentCases: Array<{ label: string; key: string; val: unknown }> = [
        { label: '200 KB binary Uint8Array', key: 'bin', val: new Uint8Array(200_000) },
        { label: 'base64 data URI', key: 'uri', val: 'data:audio/mp3;base64,SUQzAwAAAAAA' },
        { label: 'HTML/SVG script', key: 'html', val: '<svg><script>evil()</script></svg>' },
      ];
      for (const c of contentCases) {
        const badContentDelta = buildClientDelta(room, (doc) => {
          doc.getText('content').setAttribute(c.key, c.val);
        });
        const check = server.CheckIncomingUpdate(room, CLAIRE, badContentDelta);
        expect(check.Allowed, `content attribute (${c.label}) must be rejected`).toBe(false);
      }

      // 3. Valid 30 KB narration edit still succeeds cleanly after rejecting those updates
      const valid30KbText = 'ICF regional transit update. '.repeat(1_050); // ~30 KB
      const valid30KbDelta = buildClientDelta(room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', valid30KbText, 'local');
      });
      expect(server.CheckIncomingUpdate(room, CLAIRE, valid30KbDelta).Allowed).toBe(true);
      Y.applyUpdate(room.Doc, valid30KbDelta, 'human');
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);

      // 4. Empty-Content Media room also rejects root Y.Text('content') attributes via CheckIncomingUpdate
      await server.Shutdown();
      server = new MediaRoomServer();
      const emptyEnv = await openRoom('Audio Production', '');
      expect(emptyEnv.room.IsMedia).toBe(true);
      const emptyContentAttrDelta = buildClientDelta(emptyEnv.room, (doc) => {
        doc.getText('content').setAttribute('x', new Uint8Array(100_000));
      });
      expect(server.CheckIncomingUpdate(emptyEnv.room, CLAIRE, emptyContentAttrDelta).Allowed).toBe(false);

      // 5. Already-affected room with hidden 500 KB narration attribute AND content HTML attribute can be repaired via CheckIncomingUpdate
      await server.Shutdown();
      server = new MediaRoomServer();
      const repairEnv = await openRoom('Audio Production', baseJson);
      repairEnv.room.Doc.transact(() => {
        repairEnv.room.Doc
          .getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById)
          .get('line-1')!
          .setAttribute('x', new Uint8Array(500_000));
        repairEnv.room.Doc.getText('content').setAttribute('bad', '<svg><script>x</script></svg>');
      }, 'legacy-poisoned-state');
      expect(ValidateMediaYDocState(repairEnv.room.Doc).Valid).toBe(false);

      // While poisoned, an unrelated 30 KB edit that leaves the attributes intact is rejected
      const blocked30KbDelta = buildClientDelta(repairEnv.room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', valid30KbText, 'local');
      });
      expect(server.CheckIncomingUpdate(repairEnv.room, CLAIRE, blocked30KbDelta).Allowed).toBe(false);

      // Step 1 recovery: removing the 500 KB narration attribute is accepted by CheckIncomingUpdate
      const removeNarrationAttrDelta = buildClientDelta(repairEnv.room, (doc) => {
        doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!.removeAttribute('x');
      });
      expect(server.CheckIncomingUpdate(repairEnv.room, CLAIRE, removeNarrationAttrDelta).Allowed).toBe(true);
      Y.applyUpdate(repairEnv.room.Doc, removeNarrationAttrDelta, 'human');
      expect(ValidateMediaYDocState(repairEnv.room.Doc).Valid).toBe(false);

      // Step 2 recovery: removing the content HTML attribute restores full room validity
      const removeContentAttrDelta = buildClientDelta(repairEnv.room, (doc) => {
        doc.getText('content').removeAttribute('bad');
      });
      expect(server.CheckIncomingUpdate(repairEnv.room, CLAIRE, removeContentAttrDelta).Allowed).toBe(true);
      Y.applyUpdate(repairEnv.room.Doc, removeContentAttrDelta, 'human');
      expect(ValidateMediaYDocState(repairEnv.room.Doc).Valid).toBe(true);

      // After recovery, the 30 KB narration edit and working-state flush succeed cleanly
      const postRepair30KbDelta = buildClientDelta(repairEnv.room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', valid30KbText, 'local');
      });
      expect(server.CheckIncomingUpdate(repairEnv.room, CLAIRE, postRepair30KbDelta).Allowed).toBe(true);
      Y.applyUpdate(repairEnv.room.Doc, postRepair30KbDelta, 'human');
      expect(await server.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);

      // 6. Persisted working-state checkpoint with hidden content attribute is rejected during hydrate (never treated as empty)
      const poisonedCheckpointDoc = new Y.Doc();
      poisonedCheckpointDoc.getText('content').setAttribute('bin', new Uint8Array(50_000));
      const poisonedCheckpointB64 = BytesToBase64(Y.encodeStateAsUpdate(poisonedCheckpointDoc));
      poisonedCheckpointDoc.destroy();

      await server.Shutdown();
      server = new MediaRoomServer();
      const hydratedEnv = await openRoom('Audio Production', baseJson, poisonedCheckpointB64);
      expect(ValidateMediaYDocState(hydratedEnv.room.Doc).Valid).toBe(true);
      expect(Object.keys(hydratedEnv.room.Doc.getText('content').getAttributes())).toEqual([]);
      expect(ReadMediaProjectFromYDoc(hydratedEnv.room.Doc)).toEqual(base);
    });
  });

  describe('Map-key smuggling, unclosed Y.Text format markers, and live-room recovery (Cycle 4 F-1 & F-2)', () => {
    it('rejects mediaMeta/suggestions key smuggling with truncated reasons and permits recovery by deletion and by restore (F-1)', async () => {
      const base = buildAudioBase();
      const baseJson = JSON.stringify(base);
      const { room } = await openRoom('Audio Production', baseJson);
      expect(room.IsMedia).toBe(true);

      const bigBase64Key = `data:image/png;base64,${'A'.repeat(513_000)}`;
      const prose468Kb = 'ICF regional transit memo. '.repeat(17_700); // ~478 KB
      const overLongSugId = 's'.repeat(MAX_MEDIA_SUGGESTION_ID_LENGTH + 1);

      // 1. Live-room rejection of key smuggling in mediaMeta and suggestions (with truncated Reason)
      const attackCases: Array<{ label: string; mutate: (doc: Y.Doc) => void }> = [
        {
          label: '513 KB base64 key in mediaMeta',
          mutate: (doc) => doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set(bigBase64Key, '{}'),
        },
        {
          label: '513 KB base64 key in suggestions',
          mutate: (doc) => doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set(bigBase64Key, '{}'),
        },
        {
          label: '468 KB plain prose under unknown mediaMeta key',
          mutate: (doc) => doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('hiddenProse', prose468Kb),
        },
        {
          label: 'mismatched SuggestionID in suggestions',
          mutate: (doc) =>
            doc
              .getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions)
              .set('sug-a', JSON.stringify({ SuggestionID: 'sug-b', ProposedValue: 'mismatch' })),
        },
        {
          label: 'over-length SuggestionID in suggestions',
          mutate: (doc) =>
            doc
              .getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions)
              .set(overLongSugId, JSON.stringify({ SuggestionID: overLongSugId, ProposedValue: 'too long' })),
        },
      ];

      for (const attack of attackCases) {
        const badDelta = buildClientDelta(room, attack.mutate);
        const check = server.CheckIncomingUpdate(room, CLAIRE, badDelta);
        expect(check.Allowed, `${attack.label} must be rejected`).toBe(false);
        expect((check.Reason ?? '').length).toBeLessThan(320);
        expect(check.Reason ?? '').not.toContain('A'.repeat(200));
      }

      // Subsequent 20 KB narration edit still succeeds cleanly on the unpoisoned room
      const edit20Kb = 'ICF corridor milestone summary. '.repeat(650); // ~20.8 KB
      const cleanDelta = buildClientDelta(room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', edit20Kb, 'local');
      });
      expect(server.CheckIncomingUpdate(room, CLAIRE, cleanDelta).Allowed).toBe(true);
      Y.applyUpdate(room.Doc, cleanDelta, 'human');
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);

      // 2. Recovery by deletion on an already-affected room (staged across mediaMeta + suggestions)
      await server.Shutdown();
      server = new MediaRoomServer();
      const delEnv = await openRoom('Audio Production', baseJson);
      const b64Key20k = `data:image/png;base64,${'D'.repeat(20_000)}`;
      delEnv.room.Doc.transact(() => {
        delEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('hiddenProse', prose468Kb);
        delEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set(b64Key20k, '{}');
      }, 'legacy-poisoned-state');
      expect(ValidateMediaYDocState(delEnv.room.Doc).Valid).toBe(false);

      // Unrelated edit while poisoned is rejected
      const blockedDelta = buildClientDelta(delEnv.room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', edit20Kb, 'local');
      });
      expect(server.CheckIncomingUpdate(delEnv.room, CLAIRE, blockedDelta).Allowed).toBe(false);

      // Step 1: deleting unknown mediaMeta key is accepted as recovery
      const deleteMetaDelta = buildClientDelta(delEnv.room, (doc) => {
        doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).delete('hiddenProse');
      });
      expect(server.CheckIncomingUpdate(delEnv.room, CLAIRE, deleteMetaDelta).Allowed).toBe(true);
      Y.applyUpdate(delEnv.room.Doc, deleteMetaDelta, 'human');
      expect(ValidateMediaYDocState(delEnv.room.Doc).Valid).toBe(false);

      // Step 2: deleting smuggled suggestions key restores full validity
      const deleteSugDelta = buildClientDelta(delEnv.room, (doc) => {
        doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).delete(b64Key20k);
      });
      expect(server.CheckIncomingUpdate(delEnv.room, CLAIRE, deleteSugDelta).Allowed).toBe(true);
      Y.applyUpdate(delEnv.room.Doc, deleteSugDelta, 'human');
      expect(ValidateMediaYDocState(delEnv.room.Doc).Valid).toBe(true);

      const postDeleteEdit = buildClientDelta(delEnv.room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', edit20Kb, 'local');
      });
      expect(server.CheckIncomingUpdate(delEnv.room, CLAIRE, postDeleteEdit).Allowed).toBe(true);
      Y.applyUpdate(delEnv.room.Doc, postDeleteEdit, 'human');
      expect(await server.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);

      // 3. Recovery by authoritative restore removes unknown mediaMeta keys + invalid suggestions while preserving valid ones
      await server.Shutdown();
      server = new MediaRoomServer();
      const restoreEnv = await openRoom('Audio Production', baseJson);
      const validSugJson = JSON.stringify({
        SuggestionID: 'sug-valid-keep',
        ProposedValue: 'Preserve this valid ICF suggestion on restore.',
      });
      restoreEnv.room.Doc.transact(() => {
        restoreEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('hiddenProse', prose468Kb);
        restoreEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('sug-valid-keep', validSugJson);
        restoreEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('poison-empty', '{}');
      }, 'legacy-poisoned-state');
      expect(ValidateMediaYDocState(restoreEnv.room.Doc).Valid).toBe(false);

      const restoreRes = await server.ApplyServerContentMutation(
        ARTIFACT_ID,
        baseJson,
        CLAIRE,
        false,
        undefined,
        { isRestore: true },
      );
      expect(restoreRes.Success).toBe(true);
      expect(ValidateMediaYDocState(restoreEnv.room.Doc).Valid).toBe(true);
      expect(restoreEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).has('hiddenProse')).toBe(false);
      expect(restoreEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).has('poison-empty')).toBe(false);
      expect(restoreEnv.room.Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).get('sug-valid-keep')).toBe(validSugJson);
      expect(Y.encodeStateAsUpdate(restoreEnv.room.Doc).byteLength).toBeLessThan(15_000);

      const postRestoreEdit = buildClientDelta(restoreEnv.room, (doc) => {
        UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', edit20Kb, 'local');
      });
      expect(server.CheckIncomingUpdate(restoreEnv.room, CLAIRE, postRestoreEdit).Allowed).toBe(true);
      Y.applyUpdate(restoreEnv.room.Doc, postRestoreEdit, 'human');
      expect(await server.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);
    });

    it('rejects unclosed trailing Y.Text ContentFormat markers on live rooms and allows Y.Text replacement recovery (F-2)', async () => {
      const base = buildAudioBase();
      const baseJson = JSON.stringify(base);
      const { room } = await openRoom('Audio Production', baseJson);

      const injectUnclosedFormat = (yText: Y.Text, payload: string): void => {
        yText.doc!.transact((tr) => {
          yText.insert(yText.length, 'x', { src: payload });
          for (let item = yText._start; item !== null; item = item.right) {
            if (item.deleted) continue;
            if (item.content instanceof Y.ContentString && item.content.str === 'x') {
              item.delete(tr);
            } else if (item.content instanceof Y.ContentFormat && item.content.value === null) {
              item.delete(tr);
            }
          }
        });
      };

      // 1. Crafted client update with 513 KB base64 inside an unclosed ContentFormat marker is REJECTED
      const unclosedDelta = buildClientDelta(room, (doc) => {
        const yLine = doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
        injectUnclosedFormat(yLine, `data:image/png;base64,${'A'.repeat(513_000)}`);
      });
      const check = server.CheckIncomingUpdate(room, CLAIRE, unclosedDelta);
      expect(check.Allowed).toBe(false);
      expect(check.Reason).toMatch(/formatting attributes/i);

      // Same crafted attack against root Y.Text('content') is also REJECTED
      const unclosedContentDelta = buildClientDelta(room, (doc) => {
        injectUnclosedFormat(doc.getText('content'), `data:image/png;base64,${'B'.repeat(20_000)}`);
      });
      expect(server.CheckIncomingUpdate(room, CLAIRE, unclosedContentDelta).Allowed).toBe(false);

      // 2. Already-affected room with an unclosed 513 KB ContentFormat marker can recover via Y.Text replacement
      const poisonLine = room.Doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      injectUnclosedFormat(poisonLine, `data:image/png;base64,${'A'.repeat(513_000)}`);
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(false);
      expect(Y.encodeStateAsUpdate(room.Doc).byteLength).toBeGreaterThan(510_000);

      const replaceLineDelta = buildClientDelta(room, (doc) => {
        const fresh = new Y.Text();
        fresh.insert(0, base.Audio.NarrationLinesById['line-1']);
        doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).set('line-1', fresh);
      });
      expect(server.CheckIncomingUpdate(room, CLAIRE, replaceLineDelta).Allowed).toBe(true);
      Y.applyUpdate(room.Doc, replaceLineDelta, 'human');
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);
      expect(Y.encodeStateAsUpdate(room.Doc).byteLength).toBeLessThan(15_000);
      expect(await server.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(true);
    });
  });
});
