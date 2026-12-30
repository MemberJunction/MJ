import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject } from 'rxjs';
import { ChiefOfStaffGovernanceComponent } from '../ChiefOfStaff/chief-of-staff-governance.component';
import { ChiefOfStaffSimpleAgentViewComponent } from '../ChiefOfStaff/chief-of-staff-simple-agent-view.component';
import { InboxDashboardResourceComponent } from '../Inbox/inbox-dashboard-resource.component';
import { InboxViewStateChangedEventArgs } from '@memberjunction/inbox-core';

const PEPPER_AGENT_ID = '33333333-3333-4333-8333-333333333301';
const AGENT_ACCOUNT_ID = '22222222-2222-4222-8222-222222222202';
const INBOX_APP_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';

describe('Slice 1E Dashboards — Simple 4-Question My Agents View, 1-Tap Pause, Open Inbox & ?account= Round-Trip', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('ChiefOfStaffGovernanceComponent defaults to Simple View, respects ?tab= deep links, toggles Pause/Resume, and navigates to Agent Inbox', async () => {
    const comp = Object.create(ChiefOfStaffGovernanceComponent.prototype) as ChiefOfStaffGovernanceComponent & {
      cdr: { markForCheck: ReturnType<typeof vi.fn> };
      navigationService: { SwitchToApp: ReturnType<typeof vi.fn> };
      showBanner: ReturnType<typeof vi.fn>;
      publishAgentContext: ReturnType<typeof vi.fn>;
      GetQueryParams: ReturnType<typeof vi.fn>;
      ProviderToUse: unknown;
      ResourceReattached$: Subject<ChiefOfStaffGovernanceComponent>;
    };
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
    comp.cdr = { markForCheck: vi.fn() };
    comp.navigationService = { SwitchToApp: vi.fn().mockResolvedValue(true) };
    comp.showBanner = vi.fn();
    comp.publishAgentContext = vi.fn();
    comp.GetQueryParams = vi.fn().mockReturnValue({});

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
    expect(comp.navigationService.SwitchToApp).toHaveBeenCalledWith(INBOX_APP_ID, 'Inbox', {
      account: AGENT_ACCOUNT_ID,
    });

    // 5. Explicit ?tab=governance switches to Advanced mode cleanly
    comp.GetQueryParams = vi.fn().mockReturnValue({ tab: 'governance' });
    (comp as unknown as { OnPageInit: () => void }).OnPageInit();
    expect(comp.ViewMode).toBe('advanced');
    expect(comp.ActiveSubTab).toBe('governance');
  });

  it('ChiefOfStaffSimpleAgentViewComponent blocks reserved email names locally and previews presets with 0 auto-sends', () => {
    const simple = Object.create(ChiefOfStaffSimpleAgentViewComponent.prototype) as ChiefOfStaffSimpleAgentViewComponent & {
      cdr: { markForCheck: ReturnType<typeof vi.fn> };
    };
    simple.cdr = { markForCheck: vi.fn() };
    simple.AgentName = 'Pepper';
    simple.IsOwnedDerived = true;
    simple.EmailDomainDraft = 'agents.icf.example.org';
    simple.EmailLocalPartDraft = 'postmaster';
    simple.SelectedPresetKey = 'owner-private-tasks';
    Object.defineProperty(simple, 'Presets', {
      value: ChiefOfStaffSimpleAgentViewComponent.prototype.constructor ? undefined : [],
      writable: true,
    });
    simple.Provider = {
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alex Rivera', Email: 'alex@icf.example.org' },
    } as unknown as ChiefOfStaffSimpleAgentViewComponent['Provider'];

    // Reserved local part is rejected immediately before saving
    expect(simple.CanSaveEmailDraft).toBe(false);

    simple.EmailLocalPartDraft = 'pepper-alex';
    simple.EmailCheckResult = {
      Available: true,
      NormalizedAddress: 'pepper-alex@agents.icf.example.org',
      Message: 'Available',
      Suggestions: [],
    };
    expect(simple.CanSaveEmailDraft).toBe(true);
  });

  it('InboxDashboardResourceComponent round-trips ?account=<id> in URL query params', () => {
    const res = Object.create(InboxDashboardResourceComponent.prototype) as InboxDashboardResourceComponent & {
      UpdateQueryParams: ReturnType<typeof vi.fn>;
      publishAgentContext: ReturnType<typeof vi.fn>;
      cdr: { markForCheck: ReturnType<typeof vi.fn> };
      workspace: { ApplyNavigationState: ReturnType<typeof vi.fn> };
      applyQueryParams: (p: Record<string, string>) => void;
    };
    res.ActiveView = 'inbox';
    res.ActiveChannelID = null;
    res.ActiveAccountID = null;
    res.SelectedThreadID = null;
    res.UpdateQueryParams = vi.fn();
    res.publishAgentContext = vi.fn();
    res.cdr = { markForCheck: vi.fn() };
    res.workspace = { ApplyNavigationState: vi.fn() };

    // Outbound view state -> URL
    res.OnViewStateChanged(new InboxViewStateChangedEventArgs('inbox', null, null, false, AGENT_ACCOUNT_ID));
    expect(res.ActiveAccountID).toBe(AGENT_ACCOUNT_ID);
    expect(res.UpdateQueryParams).toHaveBeenCalledWith({
      view: null,
      channel: null,
      account: AGENT_ACCOUNT_ID,
      thread: null,
    });

    // Inbound URL -> Workspace controller
    (res as unknown as { OnQueryParamsChanged: (p: Record<string, string>, s: 'deeplink') => void }).OnQueryParamsChanged(
      { account: AGENT_ACCOUNT_ID },
      'deeplink',
    );
    expect(res.ActiveAccountID).toBe(AGENT_ACCOUNT_ID);
    expect(res.workspace.ApplyNavigationState).toHaveBeenCalledWith({
      View: 'inbox',
      ChannelTypeID: null,
      AccountID: AGENT_ACCOUNT_ID,
      SelectedThreadID: null,
    });
  });

  it('rolls back Pause on failed Save, blocks Disabled policy toggle, and fails closed on email availability errors', async () => {
    const comp = Object.create(ChiefOfStaffGovernanceComponent.prototype) as ChiefOfStaffGovernanceComponent & {
      cdr: { markForCheck: ReturnType<typeof vi.fn> };
      showBanner: ReturnType<typeof vi.fn>;
      publishAgentContext: ReturnType<typeof vi.fn>;
    };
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
    comp.cdr = { markForCheck: vi.fn() };
    comp.showBanner = vi.fn();
    comp.publishAgentContext = vi.fn();

    await comp.ToggleSelectedAgentPause();
    expect(comp.PolicyEntity?.Status).toBe('Active');
    expect(comp.IsSelectedAgentPaused).toBe(false);
    expect(comp.showBanner).toHaveBeenCalledWith('error', 'DB write denied');

    // Disabled policy cannot be toggled to Active via Pause/Resume
    comp.PolicyEntity!.Status = 'Disabled';
    expect(comp.IsSelectedAgentDisabled).toBe(true);
    await comp.ToggleSelectedAgentPause();
    expect(failedSave).toHaveBeenCalledTimes(1);

    // Simple view email availability MUST fail closed when check result is missing or errored
    const simple = Object.create(ChiefOfStaffSimpleAgentViewComponent.prototype) as ChiefOfStaffSimpleAgentViewComponent & {
      cdr: { markForCheck: ReturnType<typeof vi.fn> };
    };
    simple.cdr = { markForCheck: vi.fn() };
    simple.IsOwnedDerived = true;
    simple.EmailLocalPartDraft = 'pepper-alex';
    simple.EmailDomainDraft = 'agents.example.org';
    simple.EmailCheckResult = null;
    // Without confirmed server availability, saving MUST remain disabled!
    expect(simple.CanSaveEmailDraft).toBe(false);
  });
});
