import { Subject } from 'rxjs';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  setAgentContext: vi.fn(),
  setAgentClientTools: vi.fn(),
  openConversationRecord: vi.fn(),
  markForCheck: vi.fn(),
  detectChanges: vi.fn(),
  runQuery: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
  getViewEntity: vi.fn(),
}));

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  ViewChild: () => () => undefined,
  HostListener: () => () => undefined,
  OnInit: class {},
  OnDestroy: class {},
  AfterViewInit: class {},
  ChangeDetectorRef: class {},
  inject: () => ({
    markForCheck: mocks.markForCheck,
    detectChanges: mocks.detectChanges,
    GetApplicationsWithNavItems: () => [],
  }),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return {
    ...actual,
    RegisterClass: () => (target: Function) => target,
  };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    RunQuery: class {
      RunQuery = mocks.runQuery;
    },
    RunView: {
      FromMetadataProvider: () => ({
        RunView: async () => ({ Success: true, Results: [] }),
      }),
    },
  };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
  return {
    ...actual,
    ViewInfo: {
      GetViewEntity: mocks.getViewEntity,
    },
  };
});

vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {
    public Data: object | null = null;
    public ProviderToUse: { CurrentUser: { ID: string; Name: string }; Entities: object[] } = {
      CurrentUser: { ID: 'user-1', Name: 'Test User' },
      Entities: [],
    };
    protected destroy$ = new Subject<void>();
    protected getTabId(): string {
      return 'tab-1';
    }
    protected navigationService = {
      SetAgentContext: mocks.setAgentContext,
      SetAgentClientTools: mocks.setAgentClientTools,
      OpenEntityRecord: mocks.openConversationRecord,
    };
    public ngOnInit(): void {}
    public ngOnDestroy(): void {}
    public GetQueryParams(): Record<string, string> {
      return {};
    }
    public UpdateQueryParams(_params: Record<string, string | null>): void {}
    public NotifyLoadComplete(): void {}
    public NotifyDisplayNameChanged(_name: string): void {}
  },
  NavigationService: class {},
  HomeAppPinService: class {},
  SafeDetectChanges: vi.fn(),
  ReadUserJsonSetting: vi.fn((_key: string, defaultValue?: object) => defaultValue ?? {}),
  WriteUserJsonSetting: vi.fn(),
  WriteUserJsonSettingDebounced: vi.fn(),
  FlushPendingUserJsonSetting: vi.fn(),
}));

vi.mock('@memberjunction/ng-base-application', () => ({
  ApplicationManager: class {},
  BaseApplication: class {},
  MEET_APPLICATION_ID: '4FBD1C76-BE86-448D-815F-42100DCEC010',
  CreateMeetSessionOwnerToken: (prefix = 'meet-owner') => `${prefix}-test`,
}));

vi.mock('@memberjunction/ng-base-forms', () => ({
  FormResolverService: class {},
}));

vi.mock('@memberjunction/ng-entity-viewer', () => ({
  EntityViewerComponent: class {},
  ViewWorkspaceComponent: class {},
}));

vi.mock('@memberjunction/viewing-core', () => ({
  ExportColumnTypeForSQLType: vi.fn(),
}));

vi.mock('@memberjunction/ng-export-service', () => ({
  ExportService: class {},
}));

vi.mock('@memberjunction/export-engine', () => ({}));

vi.mock('@memberjunction/graphql-dataprovider', () => ({
  GraphQLDataProvider: { Instance: {} },
  GraphQLListsClient: class {},
  GraphQLMeetingClient: class {
    GetMeeting = vi.fn();
    StartMeeting = vi.fn();
  },
  GraphQLLiveKitClient: class {
    GetStatus = vi.fn(async () => ({ Enabled: false, DefaultVoice: null, ConfiguredVoices: [] }));
  },
  RealtimeModelVoices: {},
}));

vi.mock('@memberjunction/ng-dashboards/data-explorer-dashboards.module', () => ({
  IsUserViewPinnedToHome: vi.fn(() => false),
  PinUserViewToHome: vi.fn(async () => 'pinned'),
}));

vi.mock('@memberjunction/ng-file-storage', () => ({
  FileBrowserComponent: class {},
}));

vi.mock('@memberjunction/ng-conversations', () => ({
  UserHoldsAuthorization: vi.fn(() => false),
  REALTIME_ADVANCED_SESSION_CONTROLS: 'realtime-advanced',
}));

vi.mock('@memberjunction/conversations-runtime', () => ({
  ConversationsRuntime: {},
}));

vi.mock('@memberjunction/ng-mj-livekit-room', () => ({
  ParseTurnAddressing: vi.fn(),
  ParseTurnMode: vi.fn(),
  TURN_ADDRESSING_OPTIONS: [],
  TURN_MODE_OPTIONS: [],
  MEET_MEMORY_FILTERS: [],
  MEET_HOME_RECENT_MEMORY_COUNT: 5,
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: { Instance: { Config: vi.fn(), Agents: [] } },
}));

vi.mock('@memberjunction/ng-conversation-offers', () => ({}));

import type { AgentContextUpdate } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';

interface TestToolResult {
  Success: boolean;
  Data?: Record<string, string | number | boolean | null | object>;
  Message?: string;
}

interface ClientToolDefinition {
  Name: string;
  Description: string;
  ParameterSchema: Record<string, string | number | boolean | null | object>;
  Handler: (params: Record<string, string | number | boolean | null | object>) => Promise<TestToolResult>;
}

type AgentContextRecord = Record<string, string | number | boolean | null | object | undefined>;
type SharedClientTool = NonNullable<AgentContextUpdate['AgentClientTools']>[number];
const _verifySharedToolNameKey: keyof SharedClientTool = 'Name';
void _verifySharedToolNameKey;
import { ConversationFeedbackResource } from '../conversation-feedback/conversation-feedback';
import { FileBrowserResource } from './file-browser-resource.component';
import { HumanHandoffConsoleResource } from './human-handoff-console-resource.component';
import { LiveKitRoomResource } from './livekit-room-resource.component';
import { MeetingsResource } from './meetings-resource.component';
import { UserViewResource } from './view-resource.component';

function makeResourceData(overrides: Partial<ResourceData> = {}): ResourceData {
  return Object.assign(new ResourceData(), {
    ResourceRecordID: '',
    Configuration: {},
    ...overrides,
  });
}

function latestToolsFor(instance: object): ClientToolDefinition[] {
  const calls = mocks.setAgentClientTools.mock.calls.filter(([comp]) => comp === instance);
  if (calls.length === 0) {
    throw new Error('Expected SetAgentClientTools to have been called for component instance');
  }
  return calls[calls.length - 1][1] as ClientToolDefinition[];
}

function latestContextFor(instance: object): AgentContextRecord {
  const calls = mocks.setAgentContext.mock.calls.filter(([comp]) => comp === instance);
  if (calls.length === 0) {
    throw new Error('Expected SetAgentContext to have been called for component instance');
  }
  return calls[calls.length - 1][1] as AgentContextRecord;
}

describe('Explorer Agent Context & Client Tools across Resource Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('wires SetAgentContext and SetAgentClientTools on UserViewResource', async () => {
    const view = new UserViewResource(
      { markForCheck: mocks.markForCheck, detectChanges: mocks.detectChanges } as never,
      {} as never,
    );
    view.Data = makeResourceData({ Configuration: { Entity: 'Users' } });
    view.ngOnInit();

    const ctx = latestContextFor(view);
    expect(ctx['ApplicationName']).toBe('Data Explorer');
    expect(ctx['Surface']).toBe('User View');

    const tools = latestToolsFor(view);
    const names = tools.map((t) => t.Name);
    expect(names).toContain('refresh_user_view');
    expect(names).toContain('pin_user_view_to_home');
  });

  it('wires SetAgentContext and SetAgentClientTools on Meet tabs (Meetings, Console, Live Room)', async () => {
    const meetings = new MeetingsResource();
    meetings.Data = makeResourceData();
    meetings.ngOnInit();
    expect(latestContextFor(meetings)['ApplicationName']).toBe('Meet');
    const meetingTools = latestToolsFor(meetings);
    expect(meetingTools.map((t) => t.Name)).toEqual(['open_schedule_meeting', 'return_to_meetings_list']);

    const openSchedule = meetingTools.find((t) => t.Name === 'open_schedule_meeting')!;
    const schedResult = await openSchedule.Handler({});
    expect(schedResult.Success).toBe(true);
    expect(meetings.Phase).toBe('schedule');

    const handoff = new HumanHandoffConsoleResource();
    handoff.Data = makeResourceData();
    handoff.ngOnInit();
    handoff.OnOfferAccepted({ OfferID: 'offer-1', RoomName: 'room-42', Offer: {} as never });
    expect(latestContextFor(handoff)['Phase']).toBe('live');
    const leaveTool = latestToolsFor(handoff).find((t) => t.Name === 'leave_handoff_room')!;
    const leaveRes = await leaveTool.Handler({});
    expect(leaveRes.Success).toBe(true);
    expect(handoff.Phase).toBe('offers');

    const liveRoom = new LiveKitRoomResource();
    liveRoom.Data = makeResourceData();
    liveRoom.ngAfterViewInit();
    expect(latestContextFor(liveRoom)['Surface']).toBe('Live Room');
    expect(latestToolsFor(liveRoom).map((t) => t.Name)).toContain('open_live_room_phase');
  });

  it('wires SetAgentContext and SetAgentClientTools on FileBrowserResource', async () => {
    const fb = new FileBrowserResource();
    fb.Data = makeResourceData();
    fb.ngOnInit();

    const ctx = latestContextFor(fb);
    expect(ctx['ApplicationName']).toBe('Library');
    expect(ctx['Surface']).toBe('File Browser');

    const tools = latestToolsFor(fb);
    expect(tools.map((t) => t.Name)).toEqual(['navigate_file_browser_folder', 'refresh_file_browser']);

    const mockChild = {
      IsSidebarCollapsed: false,
      SelectedFolderPath: '/',
      SelectedAccount: { account: { ID: 'acct-1', Name: 'Corporate Drive' } },
      FolderTree: {},
      OnFolderNavigate: vi.fn(),
      OnFolderStructureChanged: vi.fn(),
    };
    Object.assign(fb, { fileBrowserRef: mockChild });

    const navTool = tools.find((t) => t.Name === 'navigate_file_browser_folder')!;
    const res = await navTool.Handler({ folderPath: '/Reports', sidebarCollapsed: true });
    expect(res.Success).toBe(true);
    expect(mockChild.OnFolderNavigate).toHaveBeenCalledWith('/Reports');
    expect(mockChild.IsSidebarCollapsed).toBe(true);
  });

  it('wires SetAgentContext and SetAgentClientTools on ConversationFeedbackResource', async () => {
    const feedback = new ConversationFeedbackResource();
    await feedback.ngOnInit();

    const ctx = latestContextFor(feedback);
    expect(ctx['ApplicationName']).toBe('AI');
    expect(ctx['Surface']).toBe('Agent Feedback');

    const tools = latestToolsFor(feedback);
    expect(tools.map((t) => t.Name)).toEqual(['filter_agent_feedback', 'open_feedback_conversation']);

    const filterTool = tools.find((t) => t.Name === 'filter_agent_feedback')!;
    const res = await filterTool.Handler({ ratingBand: 'low', dateRange: '7d', searchText: 'timeout' });
    expect(res.Success).toBe(true);
    expect(feedback.RatingBand).toBe('low');
    expect(feedback.DateRange).toBe('7d');
    expect(feedback.SearchTerm).toBe('timeout');
  });
});
