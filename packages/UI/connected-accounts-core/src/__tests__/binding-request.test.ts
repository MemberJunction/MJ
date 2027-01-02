// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  BuildDefaultBindingRequestScopes,
  ClassifyScopeRisk,
  ComputeBindingRequestState,
  ResolveEffectiveSelectedScopes,
  SanitizeRequestedScopes,
  type BindingRequestCardModel,
} from '../binding-request.js';
import { MJBindingRequestCardController } from '../dom/binding-request-card.controller.js';

const M365_SCOPES = [
  { Scope: 'Mail.Read', Label: 'Read Mail', Description: 'Read messages in your inbox.' },
  { Scope: 'Mail.Send', Label: 'Send Mail', Description: 'Send messages on your behalf.' },
  { Scope: 'Calendars.Read', Label: 'Read Calendar', Description: 'View your calendar events.' },
  { Scope: 'Calendars.ReadWrite', Label: 'Manage Calendar', Description: 'Create and edit calendar events.' },
];

function makeBaseModel(overrides: Partial<BindingRequestCardModel> = {}): BindingRequestCardModel {
  return {
    Principal: {
      Id: 'agent-pepper',
      Kind: 'agent',
      Name: 'Pepper',
      Subtitle: 'Chief of Staff',
    },
    Provider: {
      AccountTypeId: 'type-m365',
      ProviderCode: 'microsoft365',
      ProviderName: 'Microsoft 365',
      IsEnabledForOrg: true,
      AvailableScopes: M365_SCOPES,
    },
    ExistingAccount: {
      AccountId: 'acct-1',
      AccountTypeId: 'type-m365',
      ProviderName: 'Microsoft 365',
      ProviderCode: 'microsoft365',
      IdentitySummary: 'alex.morgan@northstar.example',
      Status: 'Connected',
      AvailableScopes: M365_SCOPES,
      GrantedScopes: ['Mail.Read', 'Calendars.Read'],
    },
    ExistingBinding: null,
    RequestedScopes: ['Mail.Read', 'Calendars.Read'],
    Reason: 'Read your inbox and today calendar events to build your briefing.',
    ...overrides,
  };
}

describe('L0 binding-request state machine & scope risk classifier', () => {
  it('classifies read vs elevated write/send/delete scopes deterministically', () => {
    expect(ClassifyScopeRisk('Mail.Read')).toBe('read');
    expect(ClassifyScopeRisk('Calendars.Read')).toBe('read');
    expect(ClassifyScopeRisk('gmail.readonly')).toBe('read');
    expect(ClassifyScopeRisk('Mail.Send')).toBe('elevated');
    expect(ClassifyScopeRisk('Mail.ReadWrite')).toBe('elevated');
    expect(ClassifyScopeRisk('Calendars.ReadWrite')).toBe('elevated');
    expect(ClassifyScopeRisk('gmail.modify')).toBe('elevated');
    expect(ClassifyScopeRisk('channels:delete')).toBe('elevated');
  });

  it('strips wildcards, prototype keys, and non-catalog scopes fail-closed', () => {
    const clean = SanitizeRequestedScopes(
      ['Mail.Read', '*', '__proto__', 'Invented.Admin', 'mail.send'],
      M365_SCOPES,
    );
    expect(clean).toEqual(['Mail.Read', 'Mail.Send']);
  });

  it('computes all 4+1 states accurately', () => {
    // 1. ready_to_bind
    const ready = ComputeBindingRequestState(makeBaseModel());
    expect(ready.Phase).toBe('ready_to_bind');
    expect(ready.PrimaryActionLabel).toBe('Approve & Bind');
    expect(ready.NeedsOAuthConsent).toBe(false);
    expect(ready.CanPrimaryAct).toBe(true);

    // 2a. expand_scopes (binding-only — token already has Mail.Send)
    const expandBindingOnly = ComputeBindingRequestState(
      makeBaseModel({
        ExistingAccount: {
          ...makeBaseModel().ExistingAccount!,
          GrantedScopes: ['Mail.Read', 'Mail.Send'],
        },
        ExistingBinding: {
          TargetId: 'agent-pepper',
          Kind: 'agent',
          BindingId: 'bind-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: ['Mail.Read'],
        },
        RequestedScopes: ['Mail.Read', 'Mail.Send'],
      }),
    );
    expect(expandBindingOnly.Phase).toBe('expand_scopes');
    expect(expandBindingOnly.NeedsOAuthConsent).toBe(false);
    expect(expandBindingOnly.PrimaryActionLabel).toBe('Expand Scopes');
    expect(expandBindingOnly.HasElevatedScopeSelected).toBe(true);

    // 2b. expand_scopes (needs OAuth incremental consent — token lacks Mail.Send)
    const expandOAuth = ComputeBindingRequestState(
      makeBaseModel({
        ExistingBinding: {
          TargetId: 'agent-pepper',
          Kind: 'agent',
          BindingId: 'bind-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: ['Mail.Read'],
        },
        RequestedScopes: ['Mail.Read', 'Mail.Send'],
      }),
    );
    expect(expandOAuth.Phase).toBe('expand_scopes');
    expect(expandOAuth.NeedsOAuthConsent).toBe(true);
    expect(expandOAuth.PrimaryActionLabel).toBe('Grant & Expand Scopes');

    // 3. reconnect_required
    const reconnect = ComputeBindingRequestState(
      makeBaseModel({
        ExistingAccount: {
          ...makeBaseModel().ExistingAccount!,
          Status: 'Expired',
          LastError: 'AADSTS700082: refresh token expired',
        },
      }),
    );
    expect(reconnect.Phase).toBe('reconnect_required');
    expect(reconnect.PrimaryActionLabel).toBe('Reconnect Microsoft 365');
    expect(reconnect.NeedsOAuthConsent).toBe(true);

    // 4a. connect_and_bind
    const connectAndBind = ComputeBindingRequestState(
      makeBaseModel({ ExistingAccount: null }),
    );
    expect(connectAndBind.Phase).toBe('connect_and_bind');
    expect(connectAndBind.PrimaryActionLabel).toBe('Connect Microsoft 365 & Bind');
    expect(connectAndBind.NeedsOAuthConsent).toBe(true);

    // 4b. org_disabled (non-admin vs admin)
    const orgDisabledUser = ComputeBindingRequestState(
      makeBaseModel({
        Provider: { ...makeBaseModel().Provider, IsEnabledForOrg: false },
        CurrentUserIsOrgAdmin: false,
      }),
    );
    expect(orgDisabledUser.Phase).toBe('org_disabled');
    expect(orgDisabledUser.CanPrimaryAct).toBe(false);

    const orgDisabledAdmin = ComputeBindingRequestState(
      makeBaseModel({
        Provider: { ...makeBaseModel().Provider, IsEnabledForOrg: false },
        CurrentUserIsOrgAdmin: true,
      }),
    );
    expect(orgDisabledAdmin.Phase).toBe('org_disabled');
    expect(orgDisabledAdmin.CanPrimaryAct).toBe(true);
    expect(orgDisabledAdmin.PrimaryActionLabel).toBe('Enable for Organization');

    // 5. bound
    const bound = ComputeBindingRequestState(
      makeBaseModel({
        ExistingBinding: {
          TargetId: 'agent-pepper',
          Kind: 'agent',
          BindingId: 'bind-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: ['Mail.Read', 'Calendars.Read'],
        },
      }),
    );
    expect(bound.Phase).toBe('bound');
    expect(bound.StatusBadgeLabel).toBe('Bound');
  });

  it('guards zero selected scopes and resolves defaults cleanly', () => {
    const model = makeBaseModel();
    expect(BuildDefaultBindingRequestScopes(model)).toEqual(['Mail.Read', 'Calendars.Read']);
    expect(ResolveEffectiveSelectedScopes(model, [])).toEqual([]);
    const empty = ComputeBindingRequestState(model, []);
    expect(empty.ZeroScopesSelected).toBe(true);
    expect(empty.CanPrimaryAct).toBe(false);
  });
});

describe('L1 MJBindingRequestCardController (DOM)', () => {
  it('renders inline card, escapes HTML in reason, shows elevated badge & cross-principal banner', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJBindingRequestCardController(host, {
      Model: makeBaseModel({
        RequestedScopes: ['Mail.Read', 'Mail.Send'],
        Reason: 'Need <img src=x onerror=alert(1)> mail access.',
        CrossPrincipalWarning: { RequestingAgentName: 'Utility Triage Agent' },
      }),
      RequireTrustedClick: false,
    });

    expect(host.querySelector('[data-mj-brc-role="cross-principal-warning"]')?.textContent).toContain(
      'Utility Triage Agent',
    );
    expect(host.querySelector('[data-mj-brc-role="reason"]')?.innerHTML).not.toContain('<img');
    expect(host.querySelector('.mj-brc-pill.elevated')?.textContent).toBe('Send / Write');

    ctrl.Destroy();
    host.remove();
  });

  it('enforces trusted click by default and allows untrusted click only when RequireTrustedClick=false', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onPrimary = vi.fn(async () => ({
      Success: true,
      UpdatedModel: makeBaseModel({
        ExistingBinding: {
          TargetId: 'agent-pepper',
          Kind: 'agent',
          BindingId: 'bind-new',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: ['Mail.Read', 'Calendars.Read'],
        },
      }),
    }));

    // Default RequireTrustedClick=true rejects synthetic jsdom click (isTrusted=false)
    const strictCtrl = new MJBindingRequestCardController(host, {
      Model: makeBaseModel(),
      OnPrimaryAction: onPrimary,
    });
    const strictBtn = host.querySelector<HTMLButtonElement>('[data-mj-brc-action="primary"]');
    strictBtn?.click();
    expect(onPrimary).not.toHaveBeenCalled();

    // With RequireTrustedClick=false, executes and transitions to bound
    strictCtrl.Update({ RequireTrustedClick: false });
    const btn = host.querySelector<HTMLButtonElement>('[data-mj-brc-action="primary"]');
    btn?.click();
    await vi.waitFor(() => {
      expect(onPrimary).toHaveBeenCalledTimes(1);
      expect(host.querySelector('.mj-brc')?.getAttribute('data-phase')).toBe('bound');
    });

    strictCtrl.Destroy();
    host.remove();
  });

  it('toggles scopes, Select all / Unselect all, and triggers OnManageAll & OnContinue', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onManage = vi.fn();
    const onContinue = vi.fn();

    const ctrl = new MJBindingRequestCardController(host, {
      Model: makeBaseModel(),
      RequireTrustedClick: false,
      OnManageAll: onManage,
      OnContinue: onContinue,
    });

    // Unselect all disables primary CTA
    host.querySelector<HTMLButtonElement>('[data-mj-brc-action="unselect-all"]')?.click();
    expect(host.querySelector<HTMLButtonElement>('[data-mj-brc-action="primary"]')?.disabled).toBe(true);

    // Select all re-enables primary CTA
    host.querySelector<HTMLButtonElement>('[data-mj-brc-action="select-all"]')?.click();
    expect(host.querySelector<HTMLButtonElement>('[data-mj-brc-action="primary"]')?.disabled).toBe(false);

    // Manage link triggers callback
    host.querySelector<HTMLButtonElement>('[data-mj-brc-action="manage-all"]')?.click();
    expect(onManage).toHaveBeenCalledTimes(1);

    // Transition to bound and click Continue
    ctrl.Update({
      Model: makeBaseModel({
        ExistingBinding: {
          TargetId: 'agent-pepper',
          Kind: 'agent',
          BindingId: 'bind-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: ['Mail.Read', 'Calendars.Read'],
        },
        ContinueLabel: 'Continue with Pepper',
      }),
    });
    host.querySelector<HTMLButtonElement>('[data-mj-brc-action="continue"]')?.click();
    expect(onContinue).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
    host.remove();
  });
});
