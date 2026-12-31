import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CompositeKey,
  RunView,
  UserInfo,
  type EntityFieldInfo,
  type EntityInfo,
  type IMetadataProvider,
  type RunViewParams,
} from '@memberjunction/core';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import {
  BIZAPPS_MEETINGS_ENTITY_NAME,
  BIZAPPS_PEOPLE_ENTITY_NAME,
  BuildBizAppsUpcomingMeetingsFilter,
  DoesBizAppsRowMatchCoreMeeting,
  LoadBizAppsUpcomingMeetings,
  MergeAndDeduplicateMeetHomeMeetings,
  SaveCoreMeetingToBizApps,
  type BizAppsMeetingSimpleRow,
} from './meet-home-bizapps-merge';

const PEOPLE_ENTITY_ID = 'aaaa1111-1111-4111-8111-111111111111';
const EMPLOYEE_SUBTYPE_ENTITY_ID = 'aaaa2222-2222-4222-8222-222222222222';
const BIZAPPS_MEETINGS_ENTITY_ID = 'bbbb1111-1111-4111-8111-111111111111';
const ORGANIZER_PERSON_ID = 'cccc1111-1111-4111-8111-111111111111';
const USER_ID = 'dddd1111-1111-4111-8111-111111111111';
const OTHER_USER_ID = 'eeee1111-1111-4111-8111-111111111111';

function makeField(name: string, allowsNull = true): EntityFieldInfo {
  return { Name: name, AllowsNull: allowsNull } as unknown as EntityFieldInfo;
}

/** Canonical `MJ_BizApps_Tasks: Meetings` metadata matching `__mj_BizAppsTasks.Meeting`. */
function makeBizAppsMeetingsEntity(
  options: {
    includeCoreMeetingID?: boolean;
    includeVisibility?: boolean;
    includeActualTimestamps?: boolean;
    isFieldCreatableByUser?: (fieldName: string, user: UserInfo) => boolean;
  } = {},
): EntityInfo {
  const fields: EntityFieldInfo[] = [
    makeField('ID', false),
    makeField('Name', false),
    makeField('Description', true),
    makeField('Status', false),
    makeField('StartsAt', false),
    makeField('EndsAt', false),
    makeField('TimeZone', false),
    makeField('LocationType', false),
    makeField('Location', true),
    makeField('VideoMeetingID', true),
    makeField('VideoJoinURL', true),
    makeField('OrganizerPersonID', false),
  ];
  if (options.includeVisibility !== false) {
    fields.push(makeField('Visibility', false));
  }
  if (options.includeCoreMeetingID) {
    fields.push(makeField('CoreMeetingID', true));
  }
  if (options.includeActualTimestamps) {
    fields.push(makeField('ActualStartedAt', true));
    fields.push(makeField('ActualEndedAt', true));
  }
  return {
    ID: BIZAPPS_MEETINGS_ENTITY_ID,
    Name: BIZAPPS_MEETINGS_ENTITY_NAME,
    Fields: fields,
    IsFieldCreatableByUser: options.isFieldCreatableByUser,
  } as unknown as EntityInfo;
}

function makePeopleEntity(): EntityInfo {
  return {
    ID: PEOPLE_ENTITY_ID,
    Name: BIZAPPS_PEOPLE_ENTITY_NAME,
    ParentID: null,
    Fields: [makeField('ID', false), makeField('LinkedUserID', true)],
  } as unknown as EntityInfo;
}

function makeEmployeeSubtypeEntity(): EntityInfo {
  return {
    ID: EMPLOYEE_SUBTYPE_ENTITY_ID,
    Name: 'Custom: Employees',
    ParentID: PEOPLE_ENTITY_ID,
    Fields: [makeField('ID', false)],
  } as unknown as EntityInfo;
}

function makeUser(
  options: {
    id?: string;
    type?: 'User' | 'Owner' | 'System';
    linkedEntityID?: string | null;
    linkedEntityRecordID?: string | null;
  } = {},
): UserInfo {
  return new UserInfo(undefined, {
    ID: options.id ?? USER_ID,
    Name: 'Alex Morgan',
    Email: 'alex.morgan@example.test',
    Type: options.type ?? 'User',
    LinkedEntityID: options.linkedEntityID ?? null,
    LinkedEntityRecordID: options.linkedEntityRecordID ?? null,
  });
}

const SAMPLE_CORE_MEETING: MeetingInfo = {
  ID: '11111111-2222-4333-8444-555555555555',
  Title: 'Q1 Roadmap Review',
  Description: 'Quarterly roadmap alignment.',
  HostUserID: USER_ID,
  RoomName: 'mj-meet-q1-roadmap',
  Status: 'Scheduled',
  ScheduledStartAt: '2026-12-30T15:00:00.000Z',
  ScheduledEndAt: '2026-12-30T15:45:00.000Z',
  JoinCode: 'ABCD234567',
  AccessPolicy: 'AuthenticatedOnly',
  WaitingRoomEnabled: false,
  RecordingPolicy: 'Allowed',
  ChatPolicy: 'Everyone',
  AllowPhoneDialIn: false,
  CreatedAt: '2026-12-29T10:00:00.000Z',
  UpdatedAt: '2026-12-29T10:00:00.000Z',
};

function makeProvider(options: {
  includeCoreMeetingID?: boolean;
  includeVisibility?: boolean;
  includeActualTimestamps?: boolean;
  includePeople?: boolean;
  isFieldCreatableByUser?: (fieldName: string, user: UserInfo) => boolean;
  user?: UserInfo;
  getEntityObject?: IMetadataProvider['GetEntityObject'];
}): IMetadataProvider {
  const meetingsEntity = makeBizAppsMeetingsEntity({
    includeCoreMeetingID: options.includeCoreMeetingID,
    includeVisibility: options.includeVisibility,
    includeActualTimestamps: options.includeActualTimestamps,
    isFieldCreatableByUser: options.isFieldCreatableByUser,
  });
  const peopleEntity = makePeopleEntity();
  const employeeEntity = makeEmployeeSubtypeEntity();
  const entities: EntityInfo[] = [meetingsEntity];
  if (options.includePeople !== false) {
    entities.push(peopleEntity, employeeEntity);
  }
  const provider: Partial<IMetadataProvider> = {
    CurrentUser:
      options.user ??
      makeUser({ linkedEntityID: PEOPLE_ENTITY_ID, linkedEntityRecordID: ORGANIZER_PERSON_ID }),
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    GetEntityObject: options.getEntityObject,
  };
  return provider as IMetadataProvider;
}

describe('meet-home-bizapps-merge — canonical MJ_BizApps_Tasks: Meetings schema', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('BuildBizAppsUpcomingMeetingsFilter', () => {
    it('uses canonical Status IN (Scheduled, InProgress) and EndsAt cutoff (never nonexistent columns/statuses)', () => {
      const entity = makeBizAppsMeetingsEntity();
      const filter = BuildBizAppsUpcomingMeetingsFilter(entity, new Date('2026-12-30T12:00:00.000Z'));

      expect(filter).toBeDefined();
      expect(filter).toContain("Status IN ('Scheduled', 'InProgress')");
      expect(filter).not.toContain("'In Progress'");
      expect(filter).not.toContain("'Live'");
      expect(filter).toContain("EndsAt IS NULL OR EndsAt >= '2026-12-29T12:00:00.000Z'");
      expect(filter).not.toContain('ScheduledEndAt');
      expect(filter).not.toContain('EndTime');
      expect(filter).not.toContain('ScheduledStartAt');
      expect(filter).not.toContain('StartTime');
      expect(filter).toContain(' AND ');
    });

    it('falls back to StartsAt when EndsAt is absent from metadata', () => {
      const entity = {
        ID: BIZAPPS_MEETINGS_ENTITY_ID,
        Name: BIZAPPS_MEETINGS_ENTITY_NAME,
        Fields: [makeField('Status', false), makeField('StartsAt', false)],
      } as unknown as EntityInfo;

      const filter = BuildBizAppsUpcomingMeetingsFilter(entity, new Date('2026-12-30T12:00:00.000Z'));
      expect(filter).toContain("Status IN ('Scheduled', 'InProgress')");
      expect(filter).toContain("StartsAt >= '2026-12-29T12:00:00.000Z'");
    });
  });

  describe('LoadBizAppsUpcomingMeetings', () => {
    it('orders by StartsAt ASC and omits CoreMeetingID from Fields before bizapps-tasks adds it', async () => {
      const runViewSpy = vi.fn(async (_params: RunViewParams) => ({
        Success: true,
        Results: [] as BizAppsMeetingSimpleRow[],
      }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      const providerWithoutCoreId = makeProvider({ includeCoreMeetingID: false });
      await LoadBizAppsUpcomingMeetings(providerWithoutCoreId);

      expect(runViewSpy).toHaveBeenCalledTimes(1);
      const callArgs = runViewSpy.mock.calls[0]![0];
      expect(callArgs.OrderBy).toBe('StartsAt ASC');
      expect(callArgs.Fields).toContain('Name');
      expect(callArgs.Fields).toContain('StartsAt');
      expect(callArgs.Fields).toContain('EndsAt');
      expect(callArgs.Fields).toContain('TimeZone');
      expect(callArgs.Fields).toContain('OrganizerPersonID');
      expect(callArgs.Fields).not.toContain('CoreMeetingID');
      expect(callArgs.Fields).not.toContain('Title');
      expect(callArgs.Fields).not.toContain('StartTime');
      expect(callArgs.Fields).not.toContain('EndTime');
    });

    it('includes CoreMeetingID in Fields once bizapps-tasks exposes it in metadata', async () => {
      const runViewSpy = vi.fn(async (_params: RunViewParams) => ({
        Success: true,
        Results: [] as BizAppsMeetingSimpleRow[],
      }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      const providerWithCoreId = makeProvider({ includeCoreMeetingID: true });
      await LoadBizAppsUpcomingMeetings(providerWithCoreId);

      const callArgs = runViewSpy.mock.calls[0]![0];
      expect(callArgs.Fields).toContain('CoreMeetingID');
    });
  });

  describe('MergeAndDeduplicateMeetHomeMeetings & DoesBizAppsRowMatchCoreMeeting', () => {
    it('reads Name, StartsAt, and EndsAtIso from BizApps rows and ranks InProgress as live alongside Core Live', () => {
      const liveBizApps: BizAppsMeetingSimpleRow = {
        ID: 'biz-live-1',
        Name: 'Executive Standup',
        Status: 'InProgress',
        StartsAt: '2026-12-30T14:00:00.000Z',
        EndsAt: '2026-12-30T14:30:00.000Z',
        TimeZone: 'America/Chicago',
        OrganizerPersonID: ORGANIZER_PERSON_ID,
      };
      const futureCore: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        ID: 'core-later-1',
        Status: 'Scheduled',
        ScheduledStartAt: '2026-12-31T18:00:00.000Z',
      };

      const merged = MergeAndDeduplicateMeetHomeMeetings([futureCore], [liveBizApps]);
      expect(merged).toHaveLength(2);
      expect(merged[0]!.Key).toBe('bizapps:biz-live-1');
      expect(merged[0]!.Title).toBe('Executive Standup');
      expect(merged[0]!.Status).toBe('InProgress');
      expect(merged[0]!.EndsAtIso).toBe('2026-12-30T14:30:00.000Z');
      expect(merged[0]!.SortTimestamp).toBe(Date.parse('2026-12-30T14:00:00.000Z'));
      expect(merged[0]!.IsPast).toBe(false);
    });

    it('matches BizApps rows by CoreMeetingID, VideoMeetingID, or VideoJoinURL /meet/<JoinCode>', () => {
      expect(
        DoesBizAppsRowMatchCoreMeeting(SAMPLE_CORE_MEETING, {
          ID: 'b1',
          CoreMeetingID: SAMPLE_CORE_MEETING.ID.toUpperCase(),
        }),
      ).toBe(true);
      expect(
        DoesBizAppsRowMatchCoreMeeting(SAMPLE_CORE_MEETING, {
          ID: 'b2',
          VideoMeetingID: SAMPLE_CORE_MEETING.ID,
        }),
      ).toBe(true);
      expect(
        DoesBizAppsRowMatchCoreMeeting(SAMPLE_CORE_MEETING, {
          ID: 'b3',
          VideoJoinURL: 'https://app.example.test/meet/abcd234567',
        }),
      ).toBe(true);
      expect(
        DoesBizAppsRowMatchCoreMeeting(SAMPLE_CORE_MEETING, {
          ID: 'b4',
          VideoJoinURL: 'https://app.example.test/meet/OTHER99999',
        }),
      ).toBe(false);
    });

    it('rejects a conflicting canonical CoreMeetingID even when VideoJoinURL carries the same join code (M9)', () => {
      expect(
        DoesBizAppsRowMatchCoreMeeting(SAMPLE_CORE_MEETING, {
          ID: 'biz-row-conflict',
          CoreMeetingID: '99999999-9999-4999-8999-999999999999',
          VideoJoinURL: 'https://other.example.test/meet/ABCD234567',
        }),
      ).toBe(false);
    });

    it('rejects VideoJoinURL from an unrelated origin or protocol-relative URL (R3-M5) and ranks canonical CoreMeetingID first (M9)', () => {
      expect(
        DoesBizAppsRowMatchCoreMeeting(
          SAMPLE_CORE_MEETING,
          {
            ID: 'biz-foreign-origin',
            VideoJoinURL: 'https://evil.example.test/meet/ABCD234567',
          },
          { ExpectedBaseUrl: 'https://app.example.test' },
        ),
      ).toBe(false);
      expect(
        DoesBizAppsRowMatchCoreMeeting(
          SAMPLE_CORE_MEETING,
          {
            ID: 'biz-protocol-relative',
            VideoJoinURL: '//evil.example.test/meet/ABCD234567',
          },
          { ExpectedBaseUrl: 'https://app.example.test' },
        ),
      ).toBe(false);

      const merged = MergeAndDeduplicateMeetHomeMeetings(
        [SAMPLE_CORE_MEETING],
        [
          {
            ID: 'biz-weak-url',
            Name: 'URL Match',
            VideoJoinURL: 'https://app.example.test/meet/ABCD234567',
          },
          {
            ID: 'biz-canonical-id',
            Name: 'Canonical Match',
            CoreMeetingID: SAMPLE_CORE_MEETING.ID,
          },
        ],
        undefined,
        { ExpectedBaseUrl: 'https://app.example.test' },
      );

      expect(merged).toHaveLength(1);
      expect(merged[0]!.BizAppsMeetingID).toBe('biz-canonical-id');
    });

    it('resolves strongest matches globally so an earlier weak URL match never steals a later canonical CoreMeetingID match (R2-M9)', () => {
      const coreFirstWeak: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        ID: 'aaaaaaaa-0000-4000-8000-000000000001',
        JoinCode: 'SHARED9999',
      };
      const coreSecondStrong: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        ID: 'bbbbbbbb-0000-4000-8000-000000000002',
        JoinCode: 'OTHER11111',
      };
      const contestedRow: BizAppsMeetingSimpleRow = {
        ID: 'biz-contested-1',
        Name: 'Contested Meeting',
        CoreMeetingID: coreSecondStrong.ID,
        VideoJoinURL: 'https://app.example.test/meet/SHARED9999',
      };

      const merged = MergeAndDeduplicateMeetHomeMeetings(
        [coreFirstWeak, coreSecondStrong],
        [contestedRow],
        undefined,
        { ExpectedBaseUrl: 'https://app.example.test' },
      );

      const firstItem = merged.find((i) => i.CoreMeeting?.ID === coreFirstWeak.ID);
      const secondItem = merged.find((i) => i.CoreMeeting?.ID === coreSecondStrong.ID);
      expect(firstItem?.BizAppsMeetingID).toBeNull();
      expect(secondItem?.BizAppsMeetingID).toBe('biz-contested-1');
    });

    it('never assigns a duplicate row weak URL match to a second Core meeting when its stronger VideoMeetingID belongs to an already-matched Core meeting (R3-M6)', () => {
      const coreA: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        ID: 'aaaaaaaa-1111-4111-8111-111111111111',
        JoinCode: 'CODEAAAAAA',
      };
      const coreB: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        ID: 'bbbbbbbb-2222-4222-8222-222222222222',
        JoinCode: 'CODEBBBBBB',
      };
      const rows: BizAppsMeetingSimpleRow[] = [
        { ID: 'biz-primary-a', Name: 'A Primary', CoreMeetingID: coreA.ID },
        // Duplicate of Core A (VideoMeetingID = coreA.ID -> score 2 for A), carrying Core B's URL (score 1 for B)
        { ID: 'biz-dup-a', Name: 'A Dup', VideoMeetingID: coreA.ID, VideoJoinURL: 'https://app.example.test/meet/CODEBBBBBB' },
      ];

      const merged = MergeAndDeduplicateMeetHomeMeetings([coreA, coreB], rows, undefined, {
        ExpectedBaseUrl: 'https://app.example.test',
      });
      expect(merged.find((i) => i.CoreMeeting?.ID === coreA.ID)?.BizAppsMeetingID).toBe('biz-primary-a');
      expect(merged.find((i) => i.CoreMeeting?.ID === coreB.ID)?.BizAppsMeetingID).toBeNull();
    });
  });

  describe('SaveCoreMeetingToBizApps', () => {
    it('builds a schema-valid MJ_BizApps_Tasks: Meetings payload WITHOUT CoreMeetingID before migration and preserves Private Visibility (H9)', async () => {
      const capturedPayloads: Array<Record<string, unknown>> = [];
      const runViewSpy = vi.fn(async (_params: RunViewParams) => ({ Success: true, Results: [] }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async (data: Record<string, unknown>) => {
          capturedPayloads.push(data);
          return true;
        }),
        Save: vi.fn(async () => true),
        PrimaryKey: CompositeKey.FromID('saved-biz-1'),
      };

      const provider = makeProvider({
        includeCoreMeetingID: false,
        getEntityObject: vi.fn(async () => fakeEntity) as unknown as IMetadataProvider['GetEntityObject'],
      });

      const liveMeeting: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        Status: 'Live',
        AccessPolicy: 'InvitedOnly',
        ScheduledStartAt: '2026-12-30T15:00:00.000Z',
        ScheduledEndAt: undefined,
      };
      const result = await SaveCoreMeetingToBizApps(provider, liveMeeting, {
        PublicBaseUrl: 'https://app.example.test',
      });

      expect(result).toEqual({ Success: true, BizAppsMeetingID: 'saved-biz-1' });
      expect(capturedPayloads).toHaveLength(1);
      const payload = capturedPayloads[0]!;
      expect(payload['Name']).toBe('Q1 Roadmap Review');
      expect(payload['Description']).toBe('Quarterly roadmap alignment.');
      expect(payload['Status']).toBe('InProgress');
      expect(payload['Visibility']).toBe('Private');
      expect(payload['StartsAt']).toBeInstanceOf(Date);
      expect(payload['EndsAt']).toBeInstanceOf(Date);
      expect((payload['EndsAt'] as Date).getTime()).toBeGreaterThan((payload['StartsAt'] as Date).getTime());
      expect(typeof payload['TimeZone']).toBe('string');
      expect((payload['TimeZone'] as string).length).toBeGreaterThan(0);
      expect(payload['LocationType']).toBe('Virtual');
      expect(payload['OrganizerPersonID']).toBe(ORGANIZER_PERSON_ID);
      expect(payload['VideoJoinURL']).toBe('https://app.example.test/meet/ABCD234567');
      // Must NOT set nonexistent columns or server-locked VideoMeetingID!
      expect(payload['Title']).toBeUndefined();
      expect(payload['StartTime']).toBeUndefined();
      expect(payload['EndTime']).toBeUndefined();
      expect(payload['CoreMeetingID']).toBeUndefined();
      expect(payload['VideoMeetingID']).toBeUndefined();

      // Dedup query must NOT mention CoreMeetingID when absent from metadata, and MUST include VideoMeetingID (with RoomName & JoinCode - R3-M3) and VideoJoinURL (M7)
      const dedupFilter = runViewSpy.mock.calls[0]![0].ExtraFilter ?? '';
      expect(dedupFilter).not.toContain('CoreMeetingID');
      expect(dedupFilter).toContain('VideoMeetingID');
      expect(dedupFilter).toContain(SAMPLE_CORE_MEETING.RoomName);
      expect(dedupFilter).toContain(SAMPLE_CORE_MEETING.JoinCode!);
      expect(dedupFilter).toContain('VideoJoinURL');
    });

    it('refuses to export a restricted meeting when Visibility is absent or caller is neither host nor Owner (H9)', async () => {
      const getEntityObject = vi.fn();
      const restrictedMeeting: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        AccessPolicy: 'InvitedOnly',
      };

      // Non-host, non-Owner user refused
      const nonHostProvider = makeProvider({
        includeCoreMeetingID: true,
        user: makeUser({ id: OTHER_USER_ID, type: 'User' }),
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });
      const nonHostRes = await SaveCoreMeetingToBizApps(nonHostProvider, restrictedMeeting);
      expect(nonHostRes.Success).toBe(false);
      expect(nonHostRes.ErrorMessage).toContain('host or an Owner');
      expect(getEntityObject).not.toHaveBeenCalled();

      // Missing Visibility metadata refused for restricted meeting
      const noVisibilityProvider = makeProvider({
        includeCoreMeetingID: true,
        includeVisibility: false,
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });
      const noVisRes = await SaveCoreMeetingToBizApps(noVisibilityProvider, restrictedMeeting);
      expect(noVisRes.Success).toBe(false);
      expect(noVisRes.ErrorMessage).toContain('Visibility');
      expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('deduplicates repeated pre-migration saves via VideoJoinURL and coalesces concurrent in-flight saves (M7/M8)', async () => {
      let existingRowId: string | null = null;
      const runViewSpy = vi.fn(async (_params: RunViewParams) => ({
        Success: true,
        Results: existingRowId
          ? [{ ID: existingRowId, VideoJoinURL: '/meet/ABCD234567', Visibility: 'Private' }]
          : [],
      }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      let releaseSave: () => void = () => undefined;
      const saveSpy = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            releaseSave = () => {
              existingRowId = 'saved-pre-mig-1';
              resolve(true);
            };
          }),
      );
      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async () => true),
        Save: saveSpy,
        PrimaryKey: CompositeKey.FromID('saved-pre-mig-1'),
      };
      const getEntityObject = vi.fn(async () => fakeEntity);
      const provider = makeProvider({
        includeCoreMeetingID: false,
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });

      // Concurrent saves coalesce into ONE write
      const p1 = SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      const p2 = SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      await vi.waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
      releaseSave();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual({ Success: true, BizAppsMeetingID: 'saved-pre-mig-1' });
      expect(r2).toEqual({ Success: true, BizAppsMeetingID: 'saved-pre-mig-1' });
      expect(saveSpy).toHaveBeenCalledTimes(1);

      // Subsequent sequential save sees existing row via VideoJoinURL dedup and does NOT insert a second row
      const r3 = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(r3).toEqual({ Success: true, BizAppsMeetingID: 'saved-pre-mig-1' });
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });

    it('fails closed when deduplication lookup returns Success=false instead of inserting a duplicate (M8)', async () => {
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: false, Results: [], ErrorMessage: 'Transient DB error' })),
      } as unknown as RunView);
      const getEntityObject = vi.fn();
      const provider = makeProvider({
        includeCoreMeetingID: true,
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });

      const res = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('Transient DB error');
      expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('writes CoreMeetingID and ActualStartedAt/ActualEndedAt when entity metadata declares them (M11)', async () => {
      const capturedPayloads: Array<Record<string, unknown>> = [];
      const runViewSpy = vi.fn(async (_params: RunViewParams) => ({ Success: true, Results: [] }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async (data: Record<string, unknown>) => {
          capturedPayloads.push(data);
          return true;
        }),
        Save: vi.fn(async () => true),
        PrimaryKey: CompositeKey.FromID('saved-biz-2'),
      };

      const provider = makeProvider({
        includeCoreMeetingID: true,
        includeActualTimestamps: true,
        user: makeUser({ linkedEntityID: EMPLOYEE_SUBTYPE_ENTITY_ID, linkedEntityRecordID: ORGANIZER_PERSON_ID }),
        getEntityObject: vi.fn(async () => fakeEntity) as unknown as IMetadataProvider['GetEntityObject'],
      });

      const endedMeeting: MeetingInfo = {
        ...SAMPLE_CORE_MEETING,
        Status: 'Ended',
        AccessPolicy: 'Open',
        StartedAt: '2026-12-30T15:02:00.000Z',
        EndedAt: '2026-12-30T15:47:00.000Z',
      };
      const result = await SaveCoreMeetingToBizApps(provider, endedMeeting);

      expect(result).toEqual({ Success: true, BizAppsMeetingID: 'saved-biz-2' });
      expect(capturedPayloads[0]!['CoreMeetingID']).toBe(SAMPLE_CORE_MEETING.ID);
      expect(capturedPayloads[0]!['Status']).toBe('Completed');
      expect(capturedPayloads[0]!['Visibility']).toBe('Standard');
      expect(capturedPayloads[0]!['OrganizerPersonID']).toBe(ORGANIZER_PERSON_ID);
      expect((capturedPayloads[0]!['ActualStartedAt'] as Date).toISOString()).toBe('2026-12-30T15:02:00.000Z');
      expect((capturedPayloads[0]!['ActualEndedAt'] as Date).toISOString()).toBe('2026-12-30T15:47:00.000Z');
      const dedupFilter = runViewSpy.mock.calls[0]![0].ExtraFilter ?? '';
      expect(dedupFilter).toContain('CoreMeetingID');
    });

    it('aborts before Save() if provider.CurrentUser switches mid-operation (M13)', async () => {
      const mutableProvider = makeProvider({
        includeCoreMeetingID: true,
        getEntityObject: vi.fn() as unknown as IMetadataProvider['GetEntityObject'],
      }) as IMetadataProvider & { CurrentUser: UserInfo };

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => {
          // Simulate account switch while dedup lookup is in flight
          mutableProvider.CurrentUser = makeUser({ id: OTHER_USER_ID });
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const res = await SaveCoreMeetingToBizApps(mutableProvider, SAMPLE_CORE_MEETING);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('Active user or organization scope changed');
    });

    it('aborts before Save() when provider.CurrentUser switches during LoadFromData (R2-M10)', async () => {
      const saveSpy = vi.fn(async () => true);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);

      let mutableProvider!: IMetadataProvider & { CurrentUser: UserInfo };
      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async () => {
          mutableProvider.CurrentUser = makeUser({ id: OTHER_USER_ID });
          return true;
        }),
        Save: saveSpy,
        PrimaryKey: CompositeKey.FromID('should-not-save'),
      };
      mutableProvider = makeProvider({
        includeCoreMeetingID: true,
        getEntityObject: vi.fn(async () => fakeEntity) as unknown as IMetadataProvider['GetEntityObject'],
      }) as IMetadataProvider & { CurrentUser: UserInfo };

      const res = await SaveCoreMeetingToBizApps(mutableProvider, SAMPLE_CORE_MEETING);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('Active user or organization scope changed');
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('refuses attaching a restricted Core meeting to an existing Standard or null-visibility BizApps row (R2-M7/R3-M4) and refuses uncorrelated pre-migration saves without JoinCode (R2-M8)', async () => {
      // R2-M7: Existing row has Visibility='Standard' while Core meeting is InvitedOnly
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({
          Success: true,
          Results: [
            {
              ID: 'biz-standard-existing',
              CoreMeetingID: SAMPLE_CORE_MEETING.ID,
              Visibility: 'Standard',
            },
          ],
        })),
      } as unknown as RunView);
      const getEntityObject = vi.fn();
      const providerWithCore = makeProvider({
        includeCoreMeetingID: true,
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });
      const resWidened = await SaveCoreMeetingToBizApps(providerWithCore, {
        ...SAMPLE_CORE_MEETING,
        AccessPolicy: 'InvitedOnly',
      });
      expect(resWidened.Success).toBe(false);
      expect(resWidened.ErrorMessage).toContain('Visibility');
      expect(getEntityObject).not.toHaveBeenCalled();

      // R3-M4: Existing row with null/missing Visibility is ALSO rejected for restricted meetings!
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({
          Success: true,
          Results: [
            {
              ID: 'biz-null-vis',
              CoreMeetingID: SAMPLE_CORE_MEETING.ID,
              Visibility: null,
            },
          ],
        })),
      } as unknown as RunView);
      const resNullVis = await SaveCoreMeetingToBizApps(providerWithCore, {
        ...SAMPLE_CORE_MEETING,
        AccessPolicy: 'InvitedOnly',
      });
      expect(resNullVis.Success).toBe(false);
      expect(resNullVis.ErrorMessage).toContain('Visibility');
      expect(getEntityObject).not.toHaveBeenCalled();

      // R2-M8: Pre-migration (no CoreMeetingID field) AND no JoinCode -> refused instead of inserting uncorrelated duplicate
      const preMigProvider = makeProvider({
        includeCoreMeetingID: false,
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });
      const resUncorrelated = await SaveCoreMeetingToBizApps(preMigProvider, {
        ...SAMPLE_CORE_MEETING,
        JoinCode: undefined,
      });
      expect(resUncorrelated.Success).toBe(false);
      expect(resUncorrelated.ErrorMessage).toContain('durable correlation');
      expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('resolves OrganizerPersonID from MJ_BizApps_Common: People.LinkedUserID when User has no LinkedEntityID', async () => {
      const capturedPayloads: Array<Record<string, unknown>> = [];
      const runViewSpy = vi.fn(async (params: RunViewParams) => {
        if (params.EntityName === BIZAPPS_PEOPLE_ENTITY_NAME) {
          return { Success: true, Results: [{ ID: ORGANIZER_PERSON_ID }] };
        }
        return { Success: true, Results: [] };
      });
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async (data: Record<string, unknown>) => {
          capturedPayloads.push(data);
          return true;
        }),
        Save: vi.fn(async () => true),
        PrimaryKey: CompositeKey.FromID('saved-biz-3'),
      };

      const provider = makeProvider({
        includeCoreMeetingID: true,
        user: makeUser({ linkedEntityID: null, linkedEntityRecordID: null }),
        getEntityObject: vi.fn(async () => fakeEntity) as unknown as IMetadataProvider['GetEntityObject'],
      });

      const result = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(result.Success).toBe(true);
      expect(capturedPayloads[0]!['OrganizerPersonID']).toBe(ORGANIZER_PERSON_ID);
    });

    it('fails cleanly before Save() when required OrganizerPersonID cannot be resolved', async () => {
      const runViewSpy = vi.fn(async (_params: RunViewParams) => ({ Success: true, Results: [] }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);
      const getEntityObject = vi.fn();

      const provider = makeProvider({
        includeCoreMeetingID: false,
        user: makeUser({ linkedEntityID: null, linkedEntityRecordID: null }),
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });

      const result = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Person');
      expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('fails closed before Save() when FLS denies Create on Visibility for a restricted meeting (R4-H2)', async () => {
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);
      const getEntityObject = vi.fn();

      const provider = makeProvider({
        includeCoreMeetingID: true,
        isFieldCreatableByUser: (fieldName) => fieldName !== 'Visibility',
        getEntityObject: getEntityObject as unknown as IMetadataProvider['GetEntityObject'],
      });

      const result = await SaveCoreMeetingToBizApps(provider, {
        ...SAMPLE_CORE_MEETING,
        AccessPolicy: 'InvitedOnly',
      });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Visibility');
      expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('omits FLS create-denied VideoJoinURL from payload when CoreMeetingID is writable (R4-H2)', async () => {
      const capturedPayloads: Array<Record<string, unknown>> = [];
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);

      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async (data: Record<string, unknown>) => {
          capturedPayloads.push(data);
          return true;
        }),
        Save: vi.fn(async () => true),
        PrimaryKey: CompositeKey.FromID('saved-biz-fls-corr'),
      };

      const provider = makeProvider({
        includeCoreMeetingID: true,
        isFieldCreatableByUser: (fieldName) => fieldName !== 'VideoJoinURL',
        getEntityObject: vi.fn(async () => fakeEntity) as unknown as IMetadataProvider['GetEntityObject'],
      });

      const result = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(result).toEqual({ Success: true, BizAppsMeetingID: 'saved-biz-fls-corr' });
      expect(capturedPayloads[0]!['CoreMeetingID']).toBe(SAMPLE_CORE_MEETING.ID);
      expect(capturedPayloads[0]).not.toHaveProperty('VideoJoinURL');
    });

    it('aborts before Save() when x-mj-organization-id dynamic header changes in place mid-export (R8-H1)', async () => {
      const saveSpy = vi.fn(async () => true);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);

      const dynamicHeaders = new Map<string, string>([['x-mj-organization-id', 'org-alpha']]);
      const fakeEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async () => {
          dynamicHeaders.set('x-mj-organization-id', 'org-beta');
          return true;
        }),
        Save: saveSpy,
        PrimaryKey: CompositeKey.FromID('should-not-save-cross-org'),
      };
      const provider = makeProvider({
        includeCoreMeetingID: true,
        getEntityObject: vi.fn(async () => fakeEntity) as unknown as IMetadataProvider['GetEntityObject'],
      }) as IMetadataProvider & { GetDynamicHeaders?: () => ReadonlyMap<string, string> };
      provider.GetDynamicHeaders = () => dynamicHeaders;

      const res = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('organization scope changed');
      expect(saveSpy).not.toHaveBeenCalled();

      // Dedup completion path: org header switches during dedup RunView -> refuses returning stale org's ExistingID!
      dynamicHeaders.set('x-mj-organization-id', 'org-alpha');
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => {
          dynamicHeaders.set('x-mj-organization-id', 'org-beta');
          return {
            Success: true,
            Results: [{ ID: 'org-alpha-existing-id', CoreMeetingID: SAMPLE_CORE_MEETING.ID, Visibility: 'Private' }],
          };
        }),
      } as unknown as RunView);
      const dedupSwitchRes = await SaveCoreMeetingToBizApps(provider, SAMPLE_CORE_MEETING);
      expect(dedupSwitchRes.Success).toBe(false);
      expect(dedupSwitchRes.BizAppsMeetingID).toBeUndefined();
      expect(dedupSwitchRes.ErrorMessage).toContain('organization scope changed');

      // Post-Save completion path: org header switches while Save() is in flight -> refuses returning saved ID!
      dynamicHeaders.set('x-mj-organization-id', 'org-alpha');
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);
      const postSaveEntity = {
        NewRecord: vi.fn(),
        LoadFromData: vi.fn(async () => true),
        Save: vi.fn(async () => {
          dynamicHeaders.set('x-mj-organization-id', 'org-beta');
          return true;
        }),
        PrimaryKey: CompositeKey.FromID('org-alpha-saved-id'),
      };
      const postSaveProvider = makeProvider({
        includeCoreMeetingID: true,
        getEntityObject: vi.fn(async () => postSaveEntity) as unknown as IMetadataProvider['GetEntityObject'],
      }) as IMetadataProvider & { GetDynamicHeaders?: () => ReadonlyMap<string, string> };
      postSaveProvider.GetDynamicHeaders = () => dynamicHeaders;
      const postSaveSwitchRes = await SaveCoreMeetingToBizApps(postSaveProvider, SAMPLE_CORE_MEETING);
      expect(postSaveSwitchRes.Success).toBe(false);
      expect(postSaveSwitchRes.BizAppsMeetingID).toBeUndefined();
      expect(postSaveSwitchRes.ErrorMessage).toContain('organization scope changed');
    });
  });
});
