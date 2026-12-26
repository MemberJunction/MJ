// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentAccountBindingRow,
  BindingChangeOperation,
  BindingTargetDescriptor,
  ConnectedAccountDescriptor,
  TargetBindingState,
} from '../index.js';
import {
  MJAccessBindingsDrawerController,
  MJAgentConnectedAccountsController,
} from '../dom/index.js';

const M365_ACCOUNT: ConnectedAccountDescriptor = {
  AccountId: 'acct-m365',
  ProviderName: 'Microsoft 365',
  ProviderCode: 'microsoft365',
  Label: 'Work',
  IdentitySummary: 'amith@bluecypress.io',
  Status: 'Connected',
  AvailableScopes: [
    { Scope: 'User.Read', Label: 'Profile' },
    { Scope: 'Mail.Read', Label: 'Mail (Read Only)' },
    { Scope: 'Mail.Send', Label: 'Mail (Send)' },
    { Scope: 'Calendars.ReadWrite', Label: 'Calendar (Read & Write)' },
  ],
};

const AGENTS: BindingTargetDescriptor[] = [
  {
    Id: 'ag-pepper',
    Kind: 'agent',
    Name: 'Pepper',
    Subtitle: 'Personal Executive Assistant',
    IsPersonal: true,
    OwnerUserId: 'user-1',
    ActionNames: ['Mail.Read', 'Calendar'],
  },
  {
    Id: 'ag-triage',
    Kind: 'agent',
    Name: 'Inbox Triage Agent',
    Subtitle: 'Organizes Outlook email threads',
    IsPersonal: false,
  },
  {
    Id: 'ag-sql',
    Kind: 'agent',
    Name: 'SQL Optimizer',
    Subtitle: 'Analyzes query plans',
    IsPersonal: false,
  },
];

const APPS: BindingTargetDescriptor[] = [
  {
    Id: 'app-ws',
    Kind: 'application',
    Name: 'Work Surfaces',
    Subtitle: 'Observes Outlook & Teams',
    BadgeLabel: 'System App',
  },
  {
    Id: 'app-crm',
    Kind: 'application',
    Name: 'CRM Activity Sync',
    Subtitle: 'Syncs threads to CRM',
  },
];

describe('L1 DOM Controllers (Single Source of Truth)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('MJAccessBindingsDrawerController renders 3-tier agents, auto-expands other on search, and flushes on Done', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const committed: Array<readonly BindingChangeOperation[]> = [];
    const onClosed = vi.fn();
    const bindings: TargetBindingState[] = [
      {
        TargetId: 'ag-pepper',
        Kind: 'agent',
        BindingId: 'bind-pepper',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: null,
      },
    ];

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: M365_ACCOUNT,
      Agents: AGENTS,
      Applications: APPS,
      Bindings: bindings,
      CurrentUserId: 'user-1',
      OnCommitBatch: async (ops) => {
        committed.push(ops);
        return { Success: true };
      },
      OnClosed: onClosed,
    });

    // 3 tiers rendered: BOUND (1), RECOMMENDED (1), and collapsed ALL OTHER (1)
    expect(host.textContent).toContain('BOUND (1)');
    expect(host.textContent).toContain('RECOMMENDED FOR MICROSOFT 365 (1)');
    expect(host.textContent).toContain('Show 1 other agent');
    expect(host.textContent).not.toContain('SQL Optimizer');

    // Typing in search auto-expands ALL OTHER AGENTS without losing the input
    const searchInput = host.querySelector<HTMLInputElement>('.mj-ca-search-input')!;
    searchInput.value = 'sql';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.textContent).toContain('ALL OTHER AGENTS (1 matching)');
    expect(host.textContent).toContain('SQL Optimizer');

    // Clear search and test Select all recommended + Unselect all scopes on Pepper
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));

    const selectRecBtn = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="bind-recommended"]',
    )!;
    selectRecBtn.click();
    expect(host.textContent).toContain('BOUND (2)');

    const unselectScopesBtn = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="unselect-all-scopes"]',
    )!;
    unselectScopesBtn.click();
    expect(host.textContent).toContain('No scopes (0 of 4)');

    // Clicking Done flushes pending changes in ONE batch BEFORE firing OnClosed
    const doneBtn = host.querySelector<HTMLButtonElement>('.mj-ca-drawer-footer .mj-ca-btn--primary')!;
    doneBtn.click();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(committed).toHaveLength(1);
    expect(committed[0]).toHaveLength(2);

    ctrl.Destroy();
  });

  it('MJAccessBindingsDrawerController keeps drawer open on failed flush so edits are never silently dropped', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onClosed = vi.fn();

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: M365_ACCOUNT,
      Agents: AGENTS,
      Applications: [],
      Bindings: [],
      CurrentUserId: 'user-1',
      OnCommitBatch: async () => ({ Success: false, ErrorMessage: 'Server rejected binding' }),
      OnClosed: onClosed,
    });

    const bindBtn = host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!;
    bindBtn.click();

    const doneBtn = host.querySelector<HTMLButtonElement>('.mj-ca-drawer-footer .mj-ca-btn--primary')!;
    doneBtn.click();
    await vi.waitFor(() => expect(ctrl.GetState().Batcher.Status).toBe('error'));
    expect(onClosed).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Save failed');
    expect(host.textContent).toContain('Retry');

    ctrl.Destroy();
  });

  it('MJAgentConnectedAccountsController renders 3-col scope grid, Bind All / Unbind All, and live debounced save pill', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);

    const committed: Array<readonly BindingChangeOperation[]> = [];
    const rows: AgentAccountBindingRow[] = [
      {
        Account: M365_ACCOUNT,
        BindingId: 'bind-m365',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: null,
      },
      {
        Account: {
          ...M365_ACCOUNT,
          AccountId: 'acct-slack',
          ProviderName: 'Slack',
          ProviderCode: 'slack',
          Label: 'Workspace',
          IdentitySummary: '@amith',
          AvailableScopes: [{ Scope: 'channels:read', Label: 'List Public Channels' }],
        },
        BindingId: null,
        IsBound: false,
        IsEnabled: true,
        AllowedScopes: null,
      },
    ];

    const ctrl = new MJAgentConnectedAccountsController(host, {
      AgentId: 'ag-pepper',
      AgentName: 'Pepper',
      Rows: rows,
      DebounceMs: 2000,
      OnCommitBatch: async (ops) => {
        committed.push(ops);
        return { Success: true };
      },
    });

    expect(host.textContent).toContain('Connected Accounts for Pepper');
    expect(host.textContent).toContain('All changes saved');
    expect(host.querySelector('.mj-ca-scope-grid--wide')).not.toBeNull();

    // Click Bind All (2)
    const bindAllBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Bind All (2)'),
    )!;
    bindAllBtn.click();
    expect(host.textContent).toContain('pending change');
    expect(committed).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2050);
    expect(committed).toHaveLength(1);
    expect(committed[0]?.[0]?.Action).toBe('bind');
    expect(committed[0]?.[0]?.AccountId).toBe('acct-slack');
    expect(host.textContent).toContain('All changes saved');

    ctrl.Destroy();
  });
});
