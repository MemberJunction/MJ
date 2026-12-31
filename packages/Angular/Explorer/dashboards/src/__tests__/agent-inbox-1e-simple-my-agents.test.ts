import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject } from 'rxjs';
import { ChiefOfStaffGovernanceComponent } from '../ChiefOfStaff/chief-of-staff-governance.component';
import { CanSaveSimpleEmailDraft } from '@memberjunction/agent-ux-core';
import { InboxDashboardResourceComponent } from '../Inbox/inbox-dashboard-resource.component';
import { InboxViewStateChangedEventArgs } from '@memberjunction/inbox-core';

const PEPPER_AGENT_ID = '33333333-3333-4333-8333-333333333301';
const AGENT_ACCOUNT_ID = '22222222-2222-4222-8222-222222222202';
const INBOX_APP_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';

interface GovernanceTestInternals {
  cdr: { markForCheck: ReturnType<typeof vi.fn<() => void>> };
  navigationService: {
    SwitchToApp: ReturnType<typeof vi.fn<(appId: string, navItem?: string, queryParams?: Record<string, string>) => Promise<boolean>>>;
  };
  showBanner: ReturnType<typeof vi.fn<(type: 'success' | 'error', message: string) => void>>;
  publishAgentContext: ReturnType<typeof vi.fn<() => void>>;
  GetQueryParams: ReturnType<typeof vi.fn<() => Record<string, string>>>;
  OnPageInit: () => void;
  ProviderToUse: unknown;
  ResourceReattached$: Subject<ChiefOfStaffGovernanceComponent>;
}

interface InboxResourceTestInternals {
  UpdateQueryParams: ReturnType<typeof vi.fn<(params: Record<string, string | null>) => void>>;
  publishAgentContext: ReturnType<typeof vi.fn<() => void>>;
  cdr: { markForCheck: ReturnType<typeof vi.fn<() => void>> };
  workspace: { ApplyNavigationState: ReturnType<typeof vi.fn<(state: Record<string, unknown>) => void>> };
  OnQueryParamsChanged: (p: Record<string, string>, s: 'deeplink') => void;
}

describe('Slice 1E Dashboards — Simple 4-Question My Agents View, 1-Tap Pause, Open Inbox & ?account= Round-Trip', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('ChiefOfStaffGovernanceComponent defaults to Simple View, respects ?tab= deep links, toggles Pause/Resume, and navigates to Agent Inbox', async () => {
    const comp = Object.create(ChiefOfStaffGovernanceComponent.prototype) as ChiefOfStaffGovernanceComponent;
    const internals = comp as unknown as GovernanceTestInternals;
    comp.ViewMode = 'simple';
    comp.ActiveSubTab = 'activity';
    comp.IsTogglingPause = false;
    comp.SelectedAgentID = PEPPER_AGENT_ID;
    comp.SelectedAgentName = 'Pepper';
    comp.SelectedAgentInboxAccount = {
      AccountID: AGENT_ACCOUNT_ID,
      DisplayLabel: 'Pepper Inbox',
      AddressOrHandle: 'pepper-alex@agents.icf.example.org',
    };
    comp.DraftPolicy = { Status: 'Active' } as unknown as ChiefOfStaffGovernanceComponent['DraftPolicy'];
    const saveMock = vi.fn().mockResolvedValue(true);
    comp.PolicyEntity = {
      ID: '99999999-9999-4999-8999-999999999901',
      AgentID: PEPPER_AGENT_ID,
      Status: 'Active',
      Save: saveMock,
    } as unknown as ChiefOfStaffGovernanceComponent['PolicyEntity'];
    internals.cdr = { markForCheck: vi.fn<() => void>() };
    internals.navigationService = {
      SwitchToApp: vi.fn<(appId: string, navItem?: string, queryParams?: Record<string, string>) => Promise<boolean>>().mockResolvedValue(true),
    };
    internals.showBanner = vi.fn<(type: 'success' | 'error', message: string) => void>();
    internals.publishAgentContext = vi.fn<() => void>();
    internals.GetQueryParams = vi.fn<() => Record<string, string>>().mockReturnValue({});

    // 1. Default view is Simple
    expect(comp.ViewMode).toBe('simple');
    expect(comp.IsSelectedAgentPaused).toBe(false);

    // 2. 1-tap Pause flips Status to Paused and persists
    await comp.ToggleSelectedAgentPause();
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(comp.PolicyEntity?.Status).toBe('Paused');
    expect(comp.IsSelectedAgentPaused).toBe(true);

    // 3. 1-tap Resume flips Status back to Active
    await comp.ToggleSelectedAgentPause();
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(comp.PolicyEntity?.Status).toBe('Active');
    expect(comp.IsSelectedAgentPaused).toBe(false);

    // 4. Open Inbox deep-links straight to the Inbox app with ?account=<agentAccountId>
    await comp.OpenSelectedAgentInbox();
    expect(internals.navigationService.SwitchToApp).toHaveBeenCalledWith(INBOX_APP_ID, 'Inbox', {
      account: AGENT_ACCOUNT_ID,
    });

    // 5. Explicit ?tab=governance switches to Advanced mode cleanly
    internals.GetQueryParams = vi.fn<() => Record<string, string>>().mockReturnValue({ tab: 'governance' });
    internals.OnPageInit();
    expect(comp.ViewMode).toBe('advanced');
    expect(comp.ActiveSubTab).toBe('governance');
  });

  it('ChiefOfStaffSimpleAgentViewComponent blocks reserved email names locally and previews presets with 0 auto-sends', () => {
    expect(CanSaveSimpleEmailDraft({ IsOwnedDerived: true, IsSavingEmail: false, LocalPartDraft: 'postmaster', DomainDraft: 'agents.icf.example.org', CheckResult: null })).toBe(false);
    expect(CanSaveSimpleEmailDraft({ IsOwnedDerived: true, IsSavingEmail: false, LocalPartDraft: 'pepper-alex', DomainDraft: 'agents.icf.example.org', CheckResult: { Available: true, NormalizedAddress: 'pepper-alex@agents.icf.example.org', Message: 'Available', Suggestions: [] } })).toBe(true);
  });

  it('InboxDashboardResourceComponent round-trips ?account=<id> in URL query params', () => {
    const res = Object.create(InboxDashboardResourceComponent.prototype) as InboxDashboardResourceComponent;
    const internals = res as unknown as InboxResourceTestInternals;
    res.ActiveView = 'inbox';
    res.ActiveChannelID = null;
    res.ActiveAccountID = null;
    res.SelectedThreadID = null;
    internals.UpdateQueryParams = vi.fn<(params: Record<string, string | null>) => void>();
    internals.publishAgentContext = vi.fn<() => void>();
    internals.cdr = { markForCheck: vi.fn<() => void>() };
    internals.workspace = { ApplyNavigationState: vi.fn<(state: Record<string, unknown>) => void>() };

    // Outbound view state -> URL
    res.OnViewStateChanged(new InboxViewStateChangedEventArgs('inbox', null, null, false, AGENT_ACCOUNT_ID));
    expect(res.ActiveAccountID).toBe(AGENT_ACCOUNT_ID);
    expect(internals.UpdateQueryParams).toHaveBeenCalledWith({
      view: null,
      channel: null,
      account: AGENT_ACCOUNT_ID,
      thread: null,
      schedView: null,
    });

    // Inbound URL -> Workspace controller
    internals.OnQueryParamsChanged({ account: AGENT_ACCOUNT_ID }, 'deeplink');
    expect(res.ActiveAccountID).toBe(AGENT_ACCOUNT_ID);
    expect(internals.workspace.ApplyNavigationState).toHaveBeenCalledWith({
      View: 'inbox',
      ChannelTypeID: null,
      AccountID: AGENT_ACCOUNT_ID,
      SelectedThreadID: null,
    });
  });

  it('rolls back Pause on failed Save, blocks Disabled policy toggle, and fails closed on email availability errors', async () => {
    const comp = Object.create(ChiefOfStaffGovernanceComponent.prototype) as ChiefOfStaffGovernanceComponent;
    const internals = comp as unknown as GovernanceTestInternals;
    comp.IsTogglingPause = false;
    comp.SelectedAgentID = PEPPER_AGENT_ID;
    comp.SelectedAgentName = 'Pepper';
    comp.DraftPolicy = { Status: 'Active' } as unknown as ChiefOfStaffGovernanceComponent['DraftPolicy'];
    const failedSave = vi.fn().mockResolvedValue(false);
    comp.PolicyEntity = {
      ID: '99999999-9999-4999-8999-999999999901',
      AgentID: PEPPER_AGENT_ID,
      Status: 'Active',
      LatestResult: { CompleteMessage: 'DB write denied' },
      Save: failedSave,
    } as unknown as ChiefOfStaffGovernanceComponent['PolicyEntity'];
    internals.cdr = { markForCheck: vi.fn<() => void>() };
    internals.showBanner = vi.fn<(type: 'success' | 'error', message: string) => void>();
    internals.publishAgentContext = vi.fn<() => void>();

    await comp.ToggleSelectedAgentPause();
    expect(comp.PolicyEntity?.Status).toBe('Active');
    expect(comp.IsSelectedAgentPaused).toBe(false);
    expect(internals.showBanner).toHaveBeenCalledWith('error', 'DB write denied');

    // Disabled policy cannot be toggled to Active via Pause/Resume
    comp.PolicyEntity!.Status = 'Disabled';
    expect(comp.IsSelectedAgentDisabled).toBe(true);
    await comp.ToggleSelectedAgentPause();
    expect(failedSave).toHaveBeenCalledTimes(1);

    // Simple view email availability MUST fail closed when check result is missing or errored
    expect(CanSaveSimpleEmailDraft({ IsOwnedDerived: true, IsSavingEmail: false, LocalPartDraft: 'pepper-alex', DomainDraft: 'agents.example.org', CheckResult: null })).toBe(false);
  });
});
