import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { ClassFactory, MJGlobal } from '@memberjunction/global';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import type { MeetProposedAction } from '@memberjunction/ng-mj-livekit-room';
import {
  AskMeetingRecapQuestion,
  BaseMeetingFollowUpTaskWriter,
  CoreMeetingFollowUpTaskWriter,
  CreateInMemoryMeetProposalSettingsStore,
  DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY,
  ExecuteMeetProposedActionAsTask,
  GetPrimaryMeetProposalSettingsStore,
  MEET_PROPOSAL_DECISIONS_SETTING_PREFIX,
  MeetProposedActionLedger,
  ResolveMeetingFollowUpTaskWriter,
  ResolveMeetingFollowUpTaskWriterAsync,
  type MeetActionExecutionResult,
  type MeetingFollowUpTaskInput,
  type MeetProposalSettingsStore,
} from './meet-ai-memory-operations';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { GraphQLAIClient, GraphQLDataProvider, GraphQLMeetingClient } from '@memberjunction/graphql-dataprovider';

/** In-memory `UserInfoEngine` settings double. */
class FakeSettings implements MeetProposalSettingsStore {
  public readonly Values = new Map<string, string>();
  public GetSetting(key: string): string | undefined {
    return this.Values.get(key);
  }
  public async SetSetting(key: string, value: string): Promise<boolean> {
    this.Values.set(key, value);
    return true;
  }
}

/** The task fields the executor writes, plus a counted Save. */
type TaskDouble = Pick<MJTaskEntity, 'Name' | 'Description' | 'TypeID' | 'EnvironmentID' | 'UserID' | 'Status' | 'NewRecord' | 'Save' | 'LatestResult'>;

function fakeProvider(save: () => Promise<boolean>, userId = '22222222-2222-4222-8222-222222222222'): IMetadataProvider {
  const user = new UserInfo(undefined, { ID: userId, Name: 'Elena Vance', Email: 'elena@example.test' });
  const provider: Pick<IMetadataProvider, 'CurrentUser' | 'GetEntityObject'> = {
    CurrentUser: user,
    GetEntityObject: (async () => {
      const task: Partial<TaskDouble> = { NewRecord: () => true, Save: save };
      return task;
    }) as IMetadataProvider['GetEntityObject'],
  };
  return provider as IMetadataProvider;
}

/**
 * Creates a clean isolated `ClassFactory` seeded with `CoreMeetingFollowUpTaskWriter` so tests
 * never mutate global `MJGlobal.Instance.ClassFactory` state or touch private fields (L3).
 */
function useIsolatedClassFactory(): ClassFactory {
  const factory = new ClassFactory();
  factory.Register(BaseMeetingFollowUpTaskWriter, CoreMeetingFollowUpTaskWriter, 'Core', 1);
  vi.spyOn(MJGlobal.Instance, 'ClassFactory', 'get').mockReturnValue(factory);
  return factory;
}

const ACTION: MeetProposedAction = { ID: 'proposal-1', Title: 'Send revised MSA', Detail: 'Owner: Elena', ProposedBy: 'Sage' };
const MEETING = { ID: 'MEETING-1', Title: 'Acme Corp sync' };

describe('MeetProposedActionLedger (H5-R2 & M17)', () => {
  afterEach(() => vi.restoreAllMocks());

  const stubTaskTypes = () =>
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => ({ Success: true, Results: [{ ID: 'tt-1', Name: 'Task' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' }),
    } as Pick<RunView, 'RunView'> as RunView);

  it('executing the same proposal twice saves exactly ONE task', async () => {
    stubTaskTypes();
    const save = vi.fn(async () => true);
    const provider = fakeProvider(save);
    const ledger = new MeetProposedActionLedger(new FakeSettings());
    const run = () => ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);

    const first = await ledger.ExecuteOnce(MEETING.ID, ACTION, run);
    const second = await ledger.ExecuteOnce(MEETING.ID, ACTION, run);

    expect(first.Success).toBe(true);
    expect(second).toEqual({ Success: true, Duplicate: true });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('concurrent approvals share one execution for the same principal', async () => {
    stubTaskTypes();
    let release: (ok: boolean) => void = () => undefined;
    const save = vi.fn(() => new Promise<boolean>((res) => (release = res)));
    const provider = fakeProvider(save);
    const ledger = new MeetProposedActionLedger(new FakeSettings());
    const run = () => ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);

    const a = ledger.ExecuteOnce(MEETING.ID, ACTION, run);
    const b = ledger.ExecuteOnce(MEETING.ID, ACTION, run);
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    release(true);
    const [ra, rb] = await Promise.all([a, b]);

    expect(save).toHaveBeenCalledTimes(1);
    expect(ra.Success).toBe(true);
    expect(rb).toMatchObject({ Success: true, Duplicate: true });
  });

  it('isolates in-flight executions and NEVER writes User A completion into User B settings after account switch (R2-H7)', async () => {
    let activeUser = 'user-a';
    const settingsByUser = new Map<string, FakeSettings>([
      ['user-a', new FakeSettings()],
      ['user-b', new FakeSettings()],
    ]);
    const dynamicSettings: MeetProposalSettingsStore = {
      GetSetting: (k) => settingsByUser.get(activeUser)?.GetSetting(k),
      SetSetting: (k, v) => settingsByUser.get(activeUser)!.SetSetting(k, v),
    };
    const ledger = new MeetProposedActionLedger(dynamicSettings, () => activeUser);

    let releaseUserA: () => void = () => undefined;
    const runA = vi.fn(
      () =>
        new Promise<MeetActionExecutionResult>((resolve) => {
          releaseUserA = () => resolve({ Success: true, TaskID: 'task-for-a' });
        }),
    );
    const actionA: MeetProposedAction = { ...ACTION, ID: 'proposal-only-a' };

    const pendingA = ledger.ExecuteOnce(MEETING.ID, actionA, runA);
    // Switch active principal to User B BEFORE User A's execution resolves!
    activeUser = 'user-b';
    releaseUserA();
    const resA = await pendingA;

    expect(resA).toEqual({ Success: true, TaskID: 'task-for-a' });
    // User B's settings store MUST NOT contain User A's approval!
    expect(settingsByUser.get('user-b')!.Values.size).toBe(0);
    expect(ledger.Decisions(MEETING.ID).Approved).toEqual([]);
  });

  it('binds settings persistence strictly per provider/user store resolver so secondary providers NEVER leak into primary settings (R3-H7)', async () => {
    const primaryStore = CreateInMemoryMeetProposalSettingsStore();
    const secondaryStore = CreateInMemoryMeetProposalSettingsStore();
    let activeScope: 'primary:u1' | 'secondary:u1' = 'secondary:u1';
    const ledger = new MeetProposedActionLedger(
      () => (activeScope === 'primary:u1' ? primaryStore : secondaryStore),
      () => activeScope,
    );

    const res = await ledger.ExecuteOnce(MEETING.ID, ACTION, async () => ({ Success: true, TaskID: 'sec-task-1' }));
    expect(res).toEqual({ Success: true, TaskID: 'sec-task-1' });
    expect(primaryStore.GetSetting(`${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}meeting-1`)).toBeUndefined();
    expect(secondaryStore.GetSetting(`${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}meeting-1`)).toContain(ACTION.ID);

    // Switching to primary scope must NOT see secondary scope's approval
    activeScope = 'primary:u1';
    expect(ledger.Decisions(MEETING.ID).Approved).toEqual([]);
  });

  it('serializes concurrent distinct approvals on the same meeting so neither overwrites the other (R2-M12)', async () => {
    const settings = new FakeSettings();
    let releaseFirstWrite: () => void = () => undefined;
    let writeCount = 0;
    const delayedStore: MeetProposalSettingsStore = {
      GetSetting: (k) => settings.GetSetting(k),
      SetSetting: async (k, v) => {
        writeCount++;
        if (writeCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstWrite = resolve;
          });
        }
        return settings.SetSetting(k, v);
      },
    };
    const ledger = new MeetProposedActionLedger(delayedStore, () => 'user-a');
    const action1: MeetProposedAction = { ...ACTION, ID: 'prop-1' };
    const action2: MeetProposedAction = { ...ACTION, ID: 'prop-2' };

    const p1 = ledger.ExecuteOnce(MEETING.ID, action1, async () => ({ Success: true, TaskID: 't1' }));
    const p2 = ledger.ExecuteOnce(MEETING.ID, action2, async () => ({ Success: true, TaskID: 't2' }));
    await vi.waitFor(() => expect(writeCount).toBe(1));
    releaseFirstWrite();
    await Promise.all([p1, p2]);

    const persisted = JSON.parse(settings.GetSetting(`${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}meeting-1`) ?? '{}') as {
      Approved?: string[];
    };
    expect(persisted.Approved).toEqual(['prop-1', 'prop-2']);
  });

  it('a failed execution is not recorded, so the user can retry', async () => {
    const ledger = new MeetProposedActionLedger(new FakeSettings());
    const execute = vi.fn(async () => ({ Success: false, ErrorMessage: 'Save rejected' }));
    expect((await ledger.ExecuteOnce(MEETING.ID, ACTION, execute)).Success).toBe(false);
    execute.mockResolvedValueOnce({ Success: true, ErrorMessage: '' });
    expect((await ledger.ExecuteOnce(MEETING.ID, ACTION, execute)).Duplicate).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('persists approved and dismissed ids per meeting, so a fresh ledger (reload) refuses re-execution', async () => {
    const settings = new FakeSettings();
    const ledger = new MeetProposedActionLedger(settings);
    await ledger.ExecuteOnce(MEETING.ID, ACTION, async () => ({ Success: true }));
    ledger.RecordDismissed(MEETING.ID, 'proposal-2');
    await Promise.resolve();

    expect([...settings.Values.keys()]).toEqual([`${MEET_PROPOSAL_DECISIONS_SETTING_PREFIX}meeting-1`]);
    const reloaded = new MeetProposedActionLedger(settings);
    expect(reloaded.Decisions(MEETING.ID)).toEqual({ Approved: ['proposal-1'], Dismissed: ['proposal-2'] });
    const execute = vi.fn(async () => ({ Success: true }));
    expect(await reloaded.ExecuteOnce(MEETING.ID, ACTION, execute)).toEqual({ Success: true, Duplicate: true });
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('BaseMeetingFollowUpTaskWriter pluggable priority strategy', () => {
  afterEach(() => vi.restoreAllMocks());

  it('defaults to CoreMeetingFollowUpTaskWriter targeting MJ: Tasks when no higher-priority plugin is registered', async () => {
    useIsolatedClassFactory();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => ({ Success: true, Results: [{ ID: 'tt-1', Name: 'Task' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' }),
    } as Pick<RunView, 'RunView'> as RunView);

    const provider = fakeProvider(async () => true);
    const resolved = ResolveMeetingFollowUpTaskWriter(provider);
    expect(resolved).toBeInstanceOf(CoreMeetingFollowUpTaskWriter);

    const result = await ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);
    expect(result.Success).toBe(true);
    expect(result.TargetEntityName).toBe('MJ: Tasks');
  });

  it('selects a higher-priority writer (e.g. bizapps-tasks) and passes a fresh minimal meeting DTO (M16)', async () => {
    const factory = useIsolatedClassFactory();
    let receivedInput: MeetingFollowUpTaskInput | null = null;

    class TestBizAppsTasksWriter extends BaseMeetingFollowUpTaskWriter {
      public override CanWrite(provider: IMetadataProvider): boolean {
        return Boolean(provider.EntityByName?.('MJ_BizApps_Tasks: Tasks'));
      }
      public override async WriteFollowUpTask(
        _provider: IMetadataProvider,
        input: MeetingFollowUpTaskInput,
      ): Promise<MeetActionExecutionResult> {
        receivedInput = input;
        return {
          Success: true,
          TaskID: `biz-task-${input.Action.ID}`,
          TargetEntityName: 'MJ_BizApps_Tasks: Tasks',
        };
      }
    }
    factory.Register(BaseMeetingFollowUpTaskWriter, TestBizAppsTasksWriter, 'TestBizAppsTasksWriter', 100);

    const providerWithBizApps: IMetadataProvider = {
      ...fakeProvider(async () => true),
      EntityByName: (name: string) =>
        name === 'MJ_BizApps_Tasks: Tasks' ? ({ ID: 'ent-tasks', Name: name } as unknown as EntityInfo) : undefined,
    };

    const fullMeeting: MeetingInfo = {
      ID: 'MEETING-SENSITIVE',
      Title: 'Executive Sync',
      HostUserID: 'host-1',
      RoomName: 'room-secret',
      Status: 'Live',
      AllowPhoneDialIn: true,
      DialInCode: '999888',
      JoinCode: 'SECRETJOIN',
      RecordingPolicy: 'Allowed',
      ChatPolicy: 'Everyone',
      CreatedAt: '2026-12-30T00:00:00.000Z',
      UpdatedAt: '2026-12-30T00:00:00.000Z',
    };

    const result = await ExecuteMeetProposedActionAsTask(providerWithBizApps, ACTION, fullMeeting);
    expect(result).toEqual({
      Success: true,
      TaskID: 'biz-task-proposal-1',
      TargetEntityName: 'MJ_BizApps_Tasks: Tasks',
    });
    expect(receivedInput).not.toBeNull();
    expect(receivedInput!.Meeting).toEqual({ ID: 'MEETING-SENSITIVE', Title: 'Executive Sync' });
    expect(receivedInput!.Meeting).not.toBe(fullMeeting);
    expect('JoinCode' in (receivedInput!.Meeting ?? {})).toBe(false);
    expect('DialInCode' in (receivedInput!.Meeting ?? {})).toBe(false);
  });

  it('discovers a deferred plugin via ClassFactory lazy loader before falling back to Core (M14)', async () => {
    const factory = useIsolatedClassFactory();

    class LazyBizAppsWriter extends BaseMeetingFollowUpTaskWriter {
      public override async WriteFollowUpTask(): Promise<MeetActionExecutionResult> {
        return { Success: true, TaskID: 'lazy-task-1', TargetEntityName: 'MJ_BizApps_Tasks: Tasks' };
      }
    }

    factory.RegisterLazyLoader(async (baseClassName, key) => {
      if (
        baseClassName === 'BaseMeetingFollowUpTaskWriter' &&
        key === DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY
      ) {
        factory.Register(
          BaseMeetingFollowUpTaskWriter,
          LazyBizAppsWriter,
          DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY,
          100,
        );
        return true;
      }
      return false;
    });

    const provider = fakeProvider(async () => true);
    const resolved = await ResolveMeetingFollowUpTaskWriterAsync(provider);
    expect(resolved).toBeInstanceOf(LazyBizAppsWriter);

    const res = await ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);
    expect(res).toEqual({ Success: true, TaskID: 'lazy-task-1', TargetEntityName: 'MJ_BizApps_Tasks: Tasks' });
  });

  it('propagates writer constructor / CanWrite errors instead of silently falling through to Core (M15)', async () => {
    const factory = useIsolatedClassFactory();
    const coreSave = vi.fn(async () => true);

    class BrokenBizAppsWriter extends BaseMeetingFollowUpTaskWriter {
      public override CanWrite(): boolean {
        throw new Error('Plugin metadata bridge exploded');
      }
      public override async WriteFollowUpTask(): Promise<MeetActionExecutionResult> {
        return { Success: true };
      }
    }
    factory.Register(BaseMeetingFollowUpTaskWriter, BrokenBizAppsWriter, 'BrokenBizAppsWriter', 100);

    const provider = fakeProvider(coreSave);
    expect(() => ResolveMeetingFollowUpTaskWriter(provider)).toThrow('Plugin metadata bridge exploded');

    const res = await ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);
    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toContain('Plugin metadata bridge exploded');
    expect(coreSave).not.toHaveBeenCalled();
  });

  it('falls back to CoreMeetingFollowUpTaskWriter ONLY when higher-priority writer CanWrite returns false', async () => {
    const factory = useIsolatedClassFactory();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => ({ Success: true, Results: [{ ID: 'tt-1', Name: 'Task' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' }),
    } as Pick<RunView, 'RunView'> as RunView);

    class IneligibleBizAppsTasksWriter extends BaseMeetingFollowUpTaskWriter {
      public override CanWrite(): boolean {
        return false;
      }
      public override async WriteFollowUpTask(): Promise<MeetActionExecutionResult> {
        throw new Error('Should never be called when CanWrite is false');
      }
    }
    factory.Register(BaseMeetingFollowUpTaskWriter, IneligibleBizAppsTasksWriter, 'IneligibleBizAppsTasksWriter', 100);

    const provider = fakeProvider(async () => true);
    const resolved = ResolveMeetingFollowUpTaskWriter(provider);
    expect(resolved).toBeInstanceOf(CoreMeetingFollowUpTaskWriter);

    const result = await ExecuteMeetProposedActionAsTask(provider, ACTION, MEETING);
    expect(result.Success).toBe(true);
    expect(result.TargetEntityName).toBe('MJ: Tasks');
  });

  it('ranks plugins strictly by ClassFactory Priority (ignoring arbitrary Metadata.Priority) and keeps Core at effective 0 (L1)', () => {
    const factory = new ClassFactory();

    class LowPluginWithFakeMeta extends BaseMeetingFollowUpTaskWriter {
      public override async WriteFollowUpTask(): Promise<MeetActionExecutionResult> {
        return { Success: true, TargetEntityName: 'Low' };
      }
    }
    class HighPlugin extends BaseMeetingFollowUpTaskWriter {
      public override async WriteFollowUpTask(): Promise<MeetActionExecutionResult> {
        return { Success: true, TargetEntityName: 'High' };
      }
    }

    // Register plugin BEFORE Core to prove reverse load-order independence
    factory.Register(BaseMeetingFollowUpTaskWriter, LowPluginWithFakeMeta, 'Low', 10, false, false, { Priority: 9999 });
    factory.Register(BaseMeetingFollowUpTaskWriter, HighPlugin, 'High', 50);
    factory.Register(BaseMeetingFollowUpTaskWriter, CoreMeetingFollowUpTaskWriter, 'Core', 1);
    vi.spyOn(MJGlobal.Instance, 'ClassFactory', 'get').mockReturnValue(factory);

    const provider = fakeProvider(async () => true);
    const resolved = ResolveMeetingFollowUpTaskWriter(provider);
    expect(resolved).toBeInstanceOf(HighPlugin);
  });

  it('returns an honest failure when provider.CurrentUser is missing or switches during async writer discovery (R3-H6)', async () => {
    const anonProvider = { CurrentUser: undefined } as unknown as IMetadataProvider;
    const result = await ExecuteMeetProposedActionAsTask(anonProvider, ACTION, MEETING);
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toContain('signed in');

    // R3-H6: Switch CurrentUser from A to B while ClassFactory lazy loader is awaiting -> MUST abort before saving!
    const factory = useIsolatedClassFactory();
    const saveSpy = vi.fn(async () => true);
    const mutableProvider = fakeProvider(saveSpy, '11111111-1111-4111-8111-111111111111') as IMetadataProvider & {
      CurrentUser: UserInfo;
    };
    factory.RegisterLazyLoader(async () => {
      mutableProvider.CurrentUser = new UserInfo(undefined, {
        ID: '99999999-9999-4999-8999-999999999999',
        Name: 'User B',
        Email: 'userb@example.test',
      });
      return false;
    });

    const switchedRes = await ExecuteMeetProposedActionAsTask(mutableProvider, ACTION, MEETING);
    expect(switchedRes.Success).toBe(false);
    expect(switchedRes.ErrorMessage).toContain('Active user changed');
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('refuses returning Success/TaskID when provider.CurrentUser switches while Core task.Save() is in flight (R4-M2)', async () => {
    useIsolatedClassFactory();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => ({
        Success: true,
        Results: [{ ID: 'tt-1', Name: 'Task' }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 0,
        ErrorMessage: '',
      }),
    } as Pick<RunView, 'RunView'> as RunView);
    let mutableProvider!: IMetadataProvider & { CurrentUser: UserInfo };
    const saveSpy = vi.fn(async () => {
      mutableProvider.CurrentUser = new UserInfo(undefined, {
        ID: '99999999-9999-4999-8999-999999999999',
        Name: 'User B',
        Email: 'userb@example.test',
      });
      return true;
    });
    mutableProvider = fakeProvider(saveSpy, '11111111-1111-4111-8111-111111111111') as IMetadataProvider & {
      CurrentUser: UserInfo;
    };

    const res = await ExecuteMeetProposedActionAsTask(mutableProvider, ACTION, MEETING);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(res.Success).toBe(false);
    expect(res.TaskID).toBeUndefined();
    expect(res.ErrorMessage).toContain('Active user changed');
  });
});

describe('AskMeetingRecapQuestion cross-provider fail-closed guard (H10)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refuses non-GraphQLDataProvider without ever falling back to global GraphQLDataProvider.Instance or reading transcript', async () => {
    const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider');
    const secondaryProvider = fakeProvider(async () => true);
    const meeting: MeetingInfo = {
      ID: 'mtg-sentinel-1',
      Title: 'Confidential Board Sync',
      HostUserID: 'host-1',
      RoomName: 'room-1',
      Status: 'Ended',
      AllowPhoneDialIn: false,
      RecordingPolicy: 'Allowed',
      ChatPolicy: 'Everyone',
      TranscriptID: 'tr-sentinel-999',
      CreatedAt: '2026-12-30T00:00:00.000Z',
      UpdatedAt: '2026-12-30T00:00:00.000Z',
    };

    const res = await AskMeetingRecapQuestion(
      secondaryProvider,
      meeting,
      { MeetingID: meeting.ID, Question: 'Summarize' },
      'Sage',
    );
    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toContain('GraphQL data provider');
    expect(runViewSpy).not.toHaveBeenCalled();
  });

  it('aborts before ExecuteSimplePrompt when provider user or ConfigData changes while loading transcript (R5-H4)', async () => {
    const promptSpy = vi.spyOn(GraphQLAIClient.prototype, 'ExecuteSimplePrompt');
    vi.spyOn(GraphQLMeetingClient.prototype, 'MeetingChatMessages').mockResolvedValue([]);

    const provider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
    const userA = new UserInfo(undefined, { ID: '11111111-1111-4111-8111-111111111111', Name: 'User A', Email: 'a@example.test' });
    const userB = new UserInfo(undefined, { ID: '99999999-9999-4999-8999-999999999999', Name: 'User B', Email: 'b@example.test' });
    let activeUser = userA;
    let activeConfig: Record<string, string> = { URL: 'https://api-a.example.test/graphql', WSURL: '', UserAPIKey: '', MJAPIKey: '' };
    Object.defineProperty(provider, 'CurrentUser', { get: () => activeUser, configurable: true });
    Object.defineProperty(provider, 'ConfigData', { get: () => activeConfig, configurable: true });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => {
        // Simulate account & connection reconfiguration mid-flight while transcript query was awaiting!
        activeUser = userB;
        activeConfig = { URL: 'https://api-b.example.test/graphql', WSURL: '', UserAPIKey: '', MJAPIKey: '' };
        return { Success: true, Results: [{ SpeakerLabel: 'Alice', Text: 'Confidential financial figures' }] };
      },
    } as unknown as RunView);

    const meeting: MeetingInfo = {
      ID: 'mtg-switch-1',
      Title: 'Board Sync',
      HostUserID: userA.ID,
      RoomName: 'room-switch',
      Status: 'Ended',
      AllowPhoneDialIn: false,
      RecordingPolicy: 'Allowed',
      ChatPolicy: 'Everyone',
      TranscriptID: 'tr-switch-1',
      CreatedAt: '2026-12-30T00:00:00.000Z',
      UpdatedAt: '2026-12-30T00:00:00.000Z',
    };

    const res = await AskMeetingRecapQuestion(provider, meeting, { MeetingID: meeting.ID, Question: 'Summarize' }, 'Sage');
    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toContain('changed');
    expect(promptSpy).not.toHaveBeenCalled();

    // R6-H1 & R6-L1: Propagates CheckRetryScope into ExecuteGQL so JWT_EXPIRED retry aborts on connection/user switch,
    // AND discards answer if user switches while ExecuteSimplePrompt is awaiting!
    promptSpy.mockRestore();
    activeUser = userA;
    activeConfig = { URL: 'https://api-a.example.test/graphql', WSURL: '', UserAPIKey: '', MJAPIKey: '' };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: async () => ({ Success: true, Results: [{ SpeakerLabel: 'Alice', Text: 'Q4 figures' }] }),
    } as unknown as RunView);

    // Case A: ExecuteGQL simulates JWT_EXPIRED retry invoking options.CheckRetryScope after user switches to B
    let retrySent = false;
    let checkRetryScopeThrew = false;
    provider.ExecuteGQL = vi.fn(async (_q, _v, _refresh, options) => {
      activeUser = userB;
      try {
        options?.CheckRetryScope?.();
      } catch (retryErr) {
        checkRetryScopeThrew = true;
        throw retryErr;
      }
      retrySent = true;
      return { ExecuteSimplePrompt: { success: true, result: 'Should never reach' } };
    }) as unknown as GraphQLDataProvider['ExecuteGQL'];
    const retryRes = await AskMeetingRecapQuestion(provider, meeting, { MeetingID: meeting.ID, Question: 'Summarize' }, 'Sage');
    expect(checkRetryScopeThrew).toBe(true);
    expect(retrySent).toBe(false);
    expect(retryRes.Success).toBe(false);
    expect(retryRes.ErrorMessage).toContain('changed');

    // Case B: User switches AFTER ExecuteGQL resolves -> post-prompt check discards answer!
    activeUser = userA;
    provider.ExecuteGQL = vi.fn(async () => {
      activeUser = userB;
      return { ExecuteSimplePrompt: { success: true, result: 'Stale confidential summary' } };
    }) as unknown as GraphQLDataProvider['ExecuteGQL'];
    const postPromptRes = await AskMeetingRecapQuestion(provider, meeting, { MeetingID: meeting.ID, Question: 'Summarize' }, 'Sage');
    expect(postPromptRes.Success).toBe(false);
    expect(postPromptRes.Answer).toBeUndefined();
    expect(postPromptRes.ErrorMessage).toContain('discarded');

    // Case C (R7-H1): Isolated organization-scope dynamic header switch (SAME user, SAME ConfigData!) during JWT_EXPIRED retry
    activeUser = userA;
    const dynamicHeaders = new Map<string, string>([['x-mj-organization-id', 'org-alpha']]);
    provider.GetDynamicHeaders = () => dynamicHeaders;
    let orgRetrySent = false;
    let orgRetryThrew = false;
    provider.ExecuteGQL = vi.fn(async (_q, _v, _refresh, options) => {
      dynamicHeaders.set('x-mj-organization-id', 'org-beta');
      try {
        options?.CheckRetryScope?.();
      } catch (err) {
        orgRetryThrew = true;
        throw err;
      }
      orgRetrySent = true;
      return { ExecuteSimplePrompt: { success: true, result: 'Cross-org leak' } };
    }) as unknown as GraphQLDataProvider['ExecuteGQL'];
    const orgSwitchRes = await AskMeetingRecapQuestion(provider, meeting, { MeetingID: meeting.ID, Question: 'Summarize' }, 'Sage');
    expect(orgRetryThrew).toBe(true);
    expect(orgRetrySent).toBe(false);
    expect(orgSwitchRes.Success).toBe(false);
    expect(orgSwitchRes.Answer).toBeUndefined();
  });

  it('GetPrimaryMeetProposalSettingsStore requires BOTH LoadedForUserId and ClientSensitiveLoadedForUserId to match expectedUserID (R4-M3)', () => {
    const userA = '11111111-1111-4111-8111-111111111111';
    const userB = '22222222-2222-4222-8222-222222222222';
    vi.spyOn(UserInfoEngine.Instance, 'Loaded', 'get').mockReturnValue(true);

    // Missing expectedUserID -> fail closed
    expect(GetPrimaryMeetProposalSettingsStore(null)).toBeNull();

    // Missing ClientSensitiveLoadedForUserId -> fail closed
    const loadedSpy = vi.spyOn(UserInfoEngine.Instance, 'LoadedForUserId', 'get').mockReturnValue(userA);
    const sensitiveSpy = vi.spyOn(UserInfoEngine.Instance, 'ClientSensitiveLoadedForUserId', 'get').mockReturnValue(null);
    expect(GetPrimaryMeetProposalSettingsStore(userA)).toBeNull();

    // Conflicting LoadedForUserId vs ClientSensitiveLoadedForUserId -> fail closed
    sensitiveSpy.mockReturnValue(userB);
    expect(GetPrimaryMeetProposalSettingsStore(userA)).toBeNull();
    expect(GetPrimaryMeetProposalSettingsStore(userB)).toBeNull();

    // Both match expectedUserID -> allowed
    loadedSpy.mockReturnValue(userA);
    sensitiveSpy.mockReturnValue(userA);
    expect(GetPrimaryMeetProposalSettingsStore(userA)).toBe(UserInfoEngine.Instance);
  });
});
