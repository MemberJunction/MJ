import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewResult, type UserInfo } from '../../../MJCore/dist/index.js';
import {
  MEETING_PROVIDER_CODES,
  MEETING_PROVIDER_IDS,
  type MJMeetingEntity,
  type MJMeetingProviderEntity,
} from '../../../MJCoreEntities/dist/index.js';
import {
  BuildMeetingIcs,
  FormatDialInTelUri,
  FormatMeetingInviteText,
  ResolveMeetingEmbedCardViewModel,
} from '../../../LiveKitRoomCore/dist/index.js';
import {
  LoadMJMeetProvider,
  MeetingProviderEngine,
  MJMeetProvider,
  MJMeetTranscriptSource,
  ResolveMeetingProviderDriver,
  ResolveMeetingProviderIDFromJoinUrl,
  ResolveTranscriptSourceDriver,
  type IMeetingCredentialResolver,
  type ITranscriptPersistenceStore,
} from '../../../MeetingProviders/dist/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('Cross-Stack MJMeetProvider, MJMeetTranscriptSource, RFC-5545 .ics & Metadata Integration (Slice 8)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('verifies metadata/meeting-providers/.meeting-providers.json and metadata/applications/.meet-application.json align with constants and ClassFactory', () => {
    LoadMJMeetProvider();

    const providersRaw = fs.readFileSync(
      path.join(REPO_ROOT, 'metadata/meeting-providers/.meeting-providers.json'),
      'utf-8',
    );
    const providers = JSON.parse(providersRaw) as Array<{
      fields: Record<string, unknown>;
      primaryKey: { ID: string };
    }>;
    const mjMeetRow = providers.find((p) => p.fields['Code'] === MEETING_PROVIDER_CODES.MJ_MEET);
    expect(mjMeetRow).toBeDefined();
    expect(mjMeetRow?.primaryKey.ID).toBe(MEETING_PROVIDER_IDS.MJ_MEET);
    expect(mjMeetRow?.fields['MeetingDriverClass']).toBe('MJMeetProvider');
    expect(mjMeetRow?.fields['TranscriptDriverClass']).toBe('MJMeetTranscriptSource');
    expect(mjMeetRow?.fields['ConnectedAccountProvider']).toBeNull();
    expect(String(mjMeetRow?.fields['DefaultConfiguration'])).toContain('"defaultAccessPolicy":"AuthenticatedOnly"');

    // Verify ClassFactory drivers match metadata keys and require zero external credentials
    const meetingDriver = ResolveMeetingProviderDriver(String(mjMeetRow?.fields['MeetingDriverClass']));
    const transcriptDriver = ResolveTranscriptSourceDriver(String(mjMeetRow?.fields['TranscriptDriverClass']));
    expect(meetingDriver).toBeInstanceOf(MJMeetProvider);
    expect(transcriptDriver).toBeInstanceOf(MJMeetTranscriptSource);
    expect(meetingDriver?.RequiresProviderCredentials).toBe(false);
    expect(transcriptDriver?.RequiresProviderCredentials).toBe(false);

    // Verify MJ: Components metadata registers both BaseDashboardPart widgets
    const meetAppRaw = fs.readFileSync(
      path.join(REPO_ROOT, 'metadata/applications/.meet-application.json'),
      'utf-8',
    );
    const meetApp = JSON.parse(meetAppRaw) as Array<{
      relatedEntities?: {
        'MJ: Components'?: Array<{ fields: Record<string, unknown>; primaryKey: { ID: string } }>;
      };
    }>;
    const components = meetApp[0]?.relatedEntities?.['MJ: Components'] ?? [];
    const driverClasses = components.map((c) => c.fields['DriverClass']);
    expect(driverClasses).toContain('MeetQuickLaunchWidget');
    expect(driverClasses).toContain('MeetUpcomingMeetingsWidget');
  });

  it('executes end-to-end MJMeetProvider scheduling -> RFC-5545 .ics invite -> Embed Card -> MJMeetTranscriptSource retrieval without OAuth credentials', async () => {
    LoadMJMeetProvider();

    const hostUser = {
      ID: '11111111-1111-4111-8111-111111111111',
      Email: 'host@memberjunction.org',
      Name: 'Host Engineer',
      Type: 'User',
    } as UserInfo;

    const providerEntity = {
      ID: MEETING_PROVIDER_IDS.MJ_MEET,
      Code: MEETING_PROVIDER_CODES.MJ_MEET,
      Name: 'MJ Meet',
      ConnectedAccountProvider: null,
      MeetingDriverClass: 'MJMeetProvider',
      TranscriptDriverClass: 'MJMeetTranscriptSource',
      DefaultConfiguration: JSON.stringify({ publicBaseUrl: 'https://meet.mj.dev' }),
      IsActive: true,
    } as MJMeetingProviderEntity;

    expect(MeetingProviderEngine.Instance.ProviderRequiresCredentials(providerEntity)).toBe(false);

    const meetingStore = new Map<string, Record<string, unknown>>();
    const participantRows: Array<Record<string, unknown>> = [];
    const transcriptId = '99999999-9999-4999-8999-999999999999';
    const activePhoneId = '66666666-6666-4666-8666-666666666666';
    const fakeMd = {
      EntityByName: (name: string) =>
        name === 'MJ: Meetings' ? { ID: 'eeeeeeee-0000-4000-8000-000000000001', Name: 'MJ: Meetings' } : undefined,
      GetEntityObject: async <T>(entityName: string): Promise<T> => {
        if (entityName === 'MJ: Meeting Participants') {
          const participant: Record<string, unknown> = {
            ID: `part-${participantRows.length + 1}`,
            LatestResult: { CompleteMessage: '' },
            NewRecord() {},
            async Save() {
              participantRows.push({ ...participant });
              return true;
            },
          };
          return participant as unknown as T;
        }
        if (entityName !== 'MJ: Meetings') {
          throw new Error(`Unexpected entity '${entityName}'`);
        }
        const record: Record<string, unknown> = {
          ID: '88888888-8888-4888-8888-888888888888',
          LatestResult: { CompleteMessage: '' },
          NewRecord() {},
          async Load(id: string) {
            const hit = meetingStore.get(id.toLowerCase());
            if (!hit) return false;
            Object.assign(record, hit);
            return true;
          },
          async Save() {
            meetingStore.set(String(record['ID']).toLowerCase(), { ...record });
            return true;
          },
          async Delete() {
            meetingStore.delete(String(record['ID']).toLowerCase());
            return true;
          },
        };
        return record as unknown as T;
      },
    } as unknown as IMetadataProvider;

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: Phone Numbers') {
          return {
            Success: true,
            Results: [{ ID: activePhoneId, Number: '+15558675309' }],
          } as RunViewResult;
        }
        if (params.EntityName === 'MJ: Meetings') {
          if (params.ExtraFilter?.includes('DialInCode =')) {
            return { Success: true, Results: [] } as RunViewResult;
          }
          const codeMatch = params.ExtraFilter?.match(/JoinCode = '([^']+)'/);
          if (codeMatch) {
            const rows = [...meetingStore.values()].filter((r) => r['JoinCode'] === codeMatch[1]);
            return { Success: true, Results: rows } as RunViewResult;
          }
          return { Success: true, Results: [...meetingStore.values()] } as RunViewResult;
        }
        if (params.EntityName === 'MJ: Transcripts') {
          return {
            Success: true,
            Results: [
              {
                ID: transcriptId,
                Title: 'Cross-Stack Integration Sync',
                LanguageCode: 'en-US',
                DurationMs: 15000,
                Status: 'Ready',
                ActiveTranscriptionRunID: 'run-int-1',
              },
            ],
          } as RunViewResult;
        }
        if (params.EntityName === 'MJ: Transcript Segments') {
          return {
            Success: true,
            Results: [
              {
                Sequence: 0,
                StartMs: 0,
                EndMs: 5000,
                SpeakerLabel: 'Host Engineer',
                SpeakerKey: 'SPEAKER_1',
                Text: 'Confirming native MJ Meet end-to-end pipeline.',
              },
            ],
          } as RunViewResult;
        }
        return { Success: true, Results: [] } as RunViewResult;
      }),
    } as unknown as RunView);

    const credSpy = vi.fn();
    const fakeCredResolver: IMeetingCredentialResolver = { ResolveForProvider: credSpy };

    // 1. Schedule Core MJ Meeting via MJMeetProvider
    const driver = new MJMeetProvider();
    const startsAt = new Date('2026-12-22T15:00:00.000Z');
    const endsAt = new Date('2026-12-22T15:30:00.000Z');
    const scheduled = await driver.CreateMeeting(
      providerEntity,
      {
        Title: 'Cross-Stack Integration Sync',
        Description: 'Verify MJMeetProvider + ICS + TranscriptSource.',
        StartsAt: startsAt,
        EndsAt: endsAt,
        TimeZone: 'UTC',
        SourceEntityID: '77777777-7777-4777-8777-777777777777',
        SourceRecordID: 'TASK-7041',
        AllowPhoneDialIn: true,
        Attendees: [{ Email: 'guest@partner.example', FullName: 'Partner Guest' }],
      },
      hostUser,
      { CredentialResolver: fakeCredResolver, MetadataProvider: fakeMd },
    );

    expect(credSpy).not.toHaveBeenCalled();
    expect(scheduled.CredentialMode).toBe('Native');
    expect(ResolveMeetingProviderIDFromJoinUrl(scheduled.JoinURL)).toBe(MEETING_PROVIDER_IDS.MJ_MEET);

    const stored = meetingStore.get(scheduled.ProviderMeetingID.toLowerCase()) as unknown as MJMeetingEntity;
    expect(stored.SourceRecordID).toBe('TASK-7041');
    expect(stored.AccessPolicy).toBe('AuthenticatedOnly');
    expect(stored.DialInPhoneNumberID).toBe(activePhoneId);
    expect(stored.DialInCode).toMatch(/^\d{6}$/);
    expect(participantRows).toHaveLength(2);
    const joinCode = stored.JoinCode!;
    const generatedPin = stored.DialInCode!;

    // 2. Build RFC-5545 .ics calendar invite & invite text with one-tap tel: dial-in
    const telUri = FormatDialInTelUri('+1 (555) 867-5309', generatedPin);
    expect(telUri).toBe(`tel:+15558675309,,${generatedPin}#`);

    const ics = BuildMeetingIcs({
      Uid: `${scheduled.ProviderMeetingID}@mj-meet`,
      Title: 'Cross-Stack Integration Sync',
      StartsAt: startsAt,
      EndsAt: endsAt,
      JoinUrl: scheduled.JoinURL,
      DialInPhoneNumber: '+1 (555) 867-5309',
      DialInCode: generatedPin,
      Organizer: { Email: hostUser.Email, DisplayName: hostUser.Name },
      Attendees: [{ Email: 'guest@partner.example', DisplayName: 'Partner Guest' }],
    });
    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('METHOD:REQUEST\r\n');
    expect(ics.replace(/\r\n /g, '')).toContain(scheduled.JoinURL);

    const inviteText = FormatMeetingInviteText({
      Title: 'Cross-Stack Integration Sync',
      StartsAt: startsAt,
      EndsAt: endsAt,
      JoinUrl: scheduled.JoinURL,
      JoinCode: joinCode,
      DialInPhoneNumber: '+1 (555) 867-5309',
      DialInCode: generatedPin,
    });
    expect(inviteText).toContain(`tel:+15558675309,,${generatedPin}#`);

    // 3. Simulate completed meeting with TranscriptID -> resolve Embed Card & TranscriptSource
    (meetingStore.get(scheduled.ProviderMeetingID.toLowerCase()) as Record<string, unknown>)['TranscriptID'] =
      transcriptId;
    const cardVm = ResolveMeetingEmbedCardViewModel({
      MeetingID: scheduled.ProviderMeetingID,
      Title: 'Cross-Stack Integration Sync',
      Status: 'Ended',
      JoinUrl: scheduled.JoinURL,
      JoinCode: joinCode,
      TranscriptID: transcriptId,
      DialInPhoneNumber: '+1 (555) 867-5309',
      DialInCode: generatedPin,
    });
    // A transcript without playable media is a notes-only recap — never "Open Replay".
    expect(cardVm.State).toBe('NotesReady');
    expect(cardVm.CanOpenReplay).toBe(false);
    expect(cardVm.CanOpenRecap).toBe(true);
    expect(cardVm.ArtifactBadgeKind).toBe('notes_only');
    expect(cardVm.DialInTelUri).toBe(`tel:+15558675309,,${generatedPin}#`);

    const fakePersistence: ITranscriptPersistenceStore = {
      FindExistingByExternalKey: vi.fn().mockResolvedValue(null),
      PersistTranscript: vi.fn(async (input) => ({
        TranscriptID: transcriptId,
        TranscriptionRunID: 'run-int-1',
        SegmentCount: input.Parsed.Segments.length,
        WordCount: input.Parsed.WordCount,
        DurationMs: input.Parsed.DurationMs,
        Speakers: input.Parsed.Speakers,
        PlainText: input.Parsed.PlainText,
      })),
    };
    const transcriptSource = new MJMeetTranscriptSource(fakeMd);
    const transcriptResult = await transcriptSource.RetrieveAndPersist(
      { JoinUrl: scheduled.JoinURL, MeetingProviderID: MEETING_PROVIDER_IDS.MJ_MEET },
      providerEntity,
      hostUser,
      {
        CredentialResolver: fakeCredResolver,
        PersistenceStore: fakePersistence,
        MetadataProvider: fakeMd,
        Retry: { MaxAttempts: 1, InitialDelayMs: 0 },
      },
    );
    expect(credSpy).not.toHaveBeenCalled();
    expect(transcriptResult.Status).toBe('Ready');
    expect(transcriptResult.SegmentCount).toBe(1);
    expect(transcriptResult.PlainText).toContain('Confirming native MJ Meet end-to-end pipeline.');
  });
});
