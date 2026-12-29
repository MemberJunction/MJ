import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentExecutionContext, EntityInfo, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import {
  BaseGraphContributor,
  BaseGraphEdgeProvider,
  GraphContributorRegistry,
  IsPrivatePersonalEntityName,
  PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
  RegisterPersonalGraphAgentBindingEvaluator,
  type GraphDataProvider,
  type MJGraphEntity,
} from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { NotetakerEdgeProvider } from '../graph/notetaker-edge-provider.js';
import { NotetakerGraphContributor, RegisterNotetakerGraphContributor } from '../graph/notetaker-graph-contributor.js';

const USERS_ENTITY_ID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6';
const ALICE_ID = 'AAAAAAAA-1111-4111-8111-000000000001';
const BOB_ID = 'BBBBBBBB-2222-4222-8222-000000000002';
const SESS_1_ID = '11111111-2222-4333-8444-000000000001';
const SESS_2_ID = '11111111-2222-4333-8444-000000000002';
const TRANSCRIPT_1_ID = '33333333-2222-4333-8444-000000000001';
const AUDIO_1_ID = '44444444-2222-4333-8444-000000000001';

function makeProvider(): IMetadataProvider {
  const entities = [
    new EntityInfo({ ID: USERS_ENTITY_ID, Name: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, BaseTable: 'User', BaseView: 'vwUsers' }),
    new EntityInfo({ ID: 'e-sess', Name: 'MJ: Notetaker Sessions', BaseTable: 'NotetakerSession', BaseView: 'vwNotetakerSessions' }),
    new EntityInfo({ ID: 'e-tr', Name: 'MJ: Transcripts', BaseTable: 'Transcript', BaseView: 'vwTranscripts' }),
    new EntityInfo({ ID: 'e-seg', Name: 'MJ: Transcript Segments', BaseTable: 'TranscriptSegment', BaseView: 'vwTranscriptSegments' }),
    new EntityInfo({ ID: 'e-file', Name: 'MJ: Files', BaseTable: 'File', BaseView: 'vwFiles' }),
    new EntityInfo({ ID: 'e-case', Name: 'Support: Cases', BaseTable: 'Case', BaseView: 'vwCases' }),
  ];

  return {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    RunView: vi.fn(async (params: RunViewParams) => {
      if (params.EntityName === 'MJ: Notetaker Sessions') {
        const allSessions = [
          {
            ID: SESS_1_ID,
            Title: 'ICF Accreditation Steering Call',
            OwnerUserID: ALICE_ID,
            HostEntityID: 'e-case',
            HostEntity: 'Support: Cases',
            HostRecordID: 'case-icf-101',
            TranscriptID: TRANSCRIPT_1_ID,
            AudioFileID: AUDIO_1_ID,
            ScratchpadMarkdown: 'Action item: review ICF ethics policy. Private email bob@secret.org.',
            Status: 'Completed',
          },
          {
            ID: SESS_2_ID,
            Title: 'Prior ICF Accreditation Audit Review',
            OwnerUserID: ALICE_ID,
            HostEntityID: null,
            HostEntity: null,
            HostRecordID: null,
            TranscriptID: null,
            AudioFileID: null,
            ScratchpadMarkdown: 'Committed to update ethics rubric before Q4 renewal.',
            Status: 'Completed',
          },
        ];
        if (params.ExtraFilter?.includes(SESS_1_ID)) {
          return { Success: true, Results: [allSessions[0]], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        return { Success: true, Results: allSessions, RowCount: allSessions.length, TotalRowCount: allSessions.length, ExecutionTime: 1, ErrorMessage: '' };
      }
      if (params.EntityName === 'MJ: Transcript Segments') {
        return {
          Success: true,
          Results: [{ Text: 'We need to verify the ICF continuing education credit policy.' }],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      }
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
    }),
  } as unknown as IMetadataProvider;
}

describe('Contributor #2 — NotetakerGraphContributor & NotetakerEdgeProvider', () => {
  afterEach(() => {
    RegisterPersonalGraphAgentBindingEvaluator(null);
    vi.restoreAllMocks();
  });

  it('registers Notetaker private entities, contributor plugin, and derived edge provider spec', () => {
    RegisterNotetakerGraphContributor();
    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseGraphContributor, 'Notetaker')).toBeDefined();
    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseGraphEdgeProvider, 'NotetakerEdgeProvider')).toBeDefined();
    expect(IsPrivatePersonalEntityName('MJ: Notetaker Sessions')).toBe(true);
    expect(IsPrivatePersonalEntityName('MJ: Notetaker Recording Shards')).toBe(true);
    expect(IsPrivatePersonalEntityName('MJ: Notetaker Session Participants')).toBe(true);

    const specs = GraphContributorRegistry.Instance.GetDerivedEdgeProviderSpecs();
    expect(specs.some((s) => s.DriverClass === 'NotetakerEdgeProvider')).toBe(true);
  });

  it('extracts PII-scrubbed meeting context and searches strictly caller own sessions', async () => {
    const provider = makeProvider();
    const alice = new UserInfo(provider, { ID: ALICE_ID, Name: 'Alice', Email: 'alice@icf-example.org', Type: 'User', IsActive: true });
    const contributor = new NotetakerGraphContributor();

    const ctx = await contributor.ExtractQueryContext(
      { EntityName: 'MJ: Notetaker Sessions', RecordID: SESS_1_ID },
      alice,
      provider,
    );
    expect(ctx).not.toBeNull();
    expect(ctx?.Title).toBe('ICF Accreditation Steering Call');
    expect(ctx?.Excerpt).toContain('continuing education credit policy');
    expect(ctx?.Excerpt).not.toContain('bob@secret.org');
    expect(ctx?.AlreadyLinkedKeys).toContain('support: cases|case-icf-101');

    const hits = await contributor.SearchOwnPrivateItems(ctx!, alice, provider, 5);
    expect(hits.map((h) => h.RecordID)).toEqual([SESS_2_ID]);

    // Refuses cross-user session ID and mismatched SourceEntityName (M7)
    const bob = new UserInfo(provider, { ID: BOB_ID, Name: 'Bob', Email: 'bob@icf-example.org', Type: 'User', IsActive: true });
    expect(
      await contributor.ExtractQueryContext(
        { EntityName: 'MJ: Notetaker Sessions', RecordID: SESS_1_ID },
        bob,
        provider,
      ),
    ).toBeNull();
    expect(
      await contributor.ExtractQueryContext(
        { EntityName: 'Support: Cases', RecordID: SESS_1_ID },
        alice,
        provider,
      ),
    ).toBeNull();
  });

  it('NotetakerEdgeProvider projects outbound links ONLY inside owning user Personal Graph and blocks unbound agents', async () => {
    const provider = makeProvider();
    const alice = new UserInfo(provider, { ID: ALICE_ID, Name: 'Alice', Email: 'alice@icf-example.org', Type: 'User', IsActive: true });
    const bob = new UserInfo(provider, { ID: BOB_ID, Name: 'Bob', Email: 'bob@icf-example.org', Type: 'User', IsActive: true });

    const aliceGraph = {
      ID: 'g-alice',
      Name: 'Personal Graph — Alice',
      ScopeEntityID: USERS_ENTITY_ID,
      ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
      ScopeRecordID: ALICE_ID,
    } as unknown as MJGraphEntity;
    const sharedGraph = { ID: 'g-shared', Name: 'Shared Graph', ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null } as unknown as MJGraphEntity;
    const graphProvider = provider as unknown as GraphDataProvider;

    const edgeProvider = new NotetakerEdgeProvider();
    // Alice inside her own personal graph -> projects Host + Transcript + AudioFile outbound edges!
    const aliceEdges = await edgeProvider.GetEdges(
      { Nodes: [{ EntityName: 'MJ: Notetaker Sessions', RecordID: SESS_1_ID }], Direction: 'Both' },
      { Graph: aliceGraph, Provider: graphProvider, User: alice, Config: { EdgeType: 'Mentions' } },
    );
    expect(aliceEdges.map((e) => `${e.TypeName}->${e.Target.EntityName}:${e.Target.RecordID}`)).toEqual([
      'Mentions->Support: Cases:case-icf-101',
      `ReferencedDocument->MJ: Transcripts:${TRANSCRIPT_1_ID}`,
      `ReferencedDocument->MJ: Files:${AUDIO_1_ID}`,
    ]);

    // Refuses shared graph and cross-user graph!
    expect(
      await edgeProvider.GetEdges(
        { Nodes: [{ EntityName: 'MJ: Notetaker Sessions', RecordID: SESS_1_ID }], Direction: 'Both' },
        { Graph: sharedGraph, Provider: graphProvider, User: alice, Config: {} },
      ),
    ).toEqual([]);
    expect(
      await edgeProvider.GetEdges(
        { Nodes: [{ EntityName: 'MJ: Notetaker Sessions', RecordID: SESS_1_ID }], Direction: 'Both' },
        { Graph: aliceGraph, Provider: graphProvider, User: bob, Config: {} },
      ),
    ).toEqual([]);

    // Refuses unbound AI agent inside AgentExecutionContext!
    RegisterPersonalGraphAgentBindingEvaluator(async () => ({ Allowed: false, ErrorCode: 'AGENT_PERSONAL_GRAPH_NOT_BOUND' }));
    await AgentExecutionContext.Instance.Run({ AgentID: 'agent-1', AgentName: 'Unbound', ContextUser: alice }, async () => {
      const blocked = await edgeProvider.GetEdges(
        { Nodes: [{ EntityName: 'MJ: Notetaker Sessions', RecordID: SESS_1_ID }], Direction: 'Both' },
        { Graph: aliceGraph, Provider: graphProvider, User: alice, Config: {} },
      );
      expect(blocked).toEqual([]);
    });
  });
});
