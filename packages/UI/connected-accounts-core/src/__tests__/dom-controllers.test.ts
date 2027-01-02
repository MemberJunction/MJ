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
  SanitizeIconClass,
  SanitizeLogoUrl,
} from '../dom/index.js';

const M365_ACCOUNT: ConnectedAccountDescriptor = {
  AccountId: 'acct-m365',
  ProviderName: 'Microsoft 365',
  ProviderCode: 'microsoft365',
  Label: 'Work',
  IdentitySummary: 'alex.morgan@northstar.example',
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

describe('L1 Sanitizers (L1)', () => {
  it('enforces strict HTTPS / safe relative LogoUrl and strict Font Awesome IconClass', () => {
    expect(SanitizeLogoUrl('https://cdn.example.com/logo.svg')).toBe(
      'https://cdn.example.com/logo.svg',
    );
    expect(SanitizeLogoUrl('/assets/m365.png')).toBe('/assets/m365.png');
    // Rejects http://, protocol-relative, backslash authority tricks, credentials, traversal, javascript:
    expect(SanitizeLogoUrl('http://cdn.example.com/logo.png')).toBeNull();
    expect(SanitizeLogoUrl('/\\evil.com/x.png')).toBeNull();
    expect(SanitizeLogoUrl('//evil.com/x.png')).toBeNull();
    expect(SanitizeLogoUrl('https://user:pass@evil.com/x.png')).toBeNull();
    expect(SanitizeLogoUrl('/assets/../secret.png')).toBeNull();
    expect(SanitizeLogoUrl('javascript:alert(1)')).toBeNull();

    expect(SanitizeIconClass('fa-solid fa-plug')).toBe('fa-solid fa-plug');
    expect(SanitizeIconClass('fa-brands fa-microsoft')).toBe('fa-brands fa-microsoft');
    expect(SanitizeIconClass('fa-plug')).toBeNull();
    expect(SanitizeIconClass('fa-solid fa-plug" onclick="alert(1)')).toBeNull();
  });
});

describe('L1 DOM Controllers (Single Source of Truth)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('MJAccessBindingsDrawerController preserves Save now button identity across 100ms countdown ticks (H5)', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const committed: Array<readonly BindingChangeOperation[]> = [];

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: M365_ACCOUNT,
      Agents: AGENTS,
      Applications: APPS,
      Bindings: [],
      CurrentUserId: 'user-1',
      DebounceMs: 2000,
      OnCommitBatch: async (ops) => {
        committed.push(ops);
        return { Success: true };
      },
    });

    const bindBtn = host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!;
    bindBtn.click();

    const saveNowBtnBefore = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="save-now"]',
    )!;
    const liveAnnouncer = host.querySelector<HTMLElement>('.mj-ca-sr-only[aria-live="polite"]')!;
    expect(saveNowBtnBefore).not.toBeNull();
    const initialAnnouncement = liveAnnouncer.textContent;

    // Simulate mousedown before tick, advance 300ms (3 countdown ticks!), then mouseup + click on the SAME button node
    saveNowBtnBefore.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);

    const saveNowBtnAfter = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="save-now"]',
    )!;
    expect(saveNowBtnAfter).toBe(saveNowBtnBefore); // Exact same DOM node — never detached!
    expect(liveAnnouncer.textContent).toBe(initialAnnouncement); // Live region NOT spammed on countdown ticks!

    saveNowBtnAfter.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    saveNowBtnAfter.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(10);

    expect(committed).toHaveLength(1);
    expect(host.textContent).toContain('All changes saved');
    ctrl.Destroy();
  });

  it('MJAccessBindingsDrawerController scopes "Unselect all visible" strictly to session-added items (M1)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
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
      OnCommitBatch: async () => ({ Success: true }),
    });

    // Expand ALL OTHER AGENTS
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="toggle-other-agents"]')!.click();
    const unselectOtherInitial = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="unbind-all-visible-other"]',
    )!;
    // Disabled initially because nothing was bound from Other — NEVER unbinds pre-existing BOUND agents!
    expect(unselectOtherInitial.disabled).toBe(true);

    // Click "Select all visible" under ALL OTHER AGENTS -> binds SQL Optimizer
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind-all-visible-other"]')!.click();
    expect(host.textContent).toContain('BOUND (2)');

    // Now "Unselect all visible" unbinds ONLY SQL Optimizer and keeps pre-existing Pepper bound!
    const unselectOtherActive = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="unbind-all-visible-other"]',
    )!;
    expect(unselectOtherActive.disabled).toBe(false);
    unselectOtherActive.click();
    expect(host.textContent).toContain('BOUND (1)');
    expect(host.textContent).toContain('Pepper');
    ctrl.Destroy();
  });

  it('MJAccessBindingsDrawerController drains mid-save edits before firing OnClosed (H4)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onClosed = vi.fn();
    let releaseFirst!: () => void;
    const committed: Array<readonly BindingChangeOperation[]> = [];

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: M365_ACCOUNT,
      Agents: AGENTS,
      Applications: [],
      Bindings: [],
      CurrentUserId: 'user-1',
      OnCommitBatch: async (ops) => {
        committed.push(ops);
        if (committed.length === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        return { Success: true };
      },
      OnClosed: onClosed,
    });

    // Bind Pepper and click Save now (starts commit #1)
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!.click();
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="save-now"]')!.click();
    expect(ctrl.GetState().Batcher.Status).toBe('saving');

    // While saving, click another Bind AND press Escape to close!
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    releaseFirst();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(committed).toHaveLength(2);
    ctrl.Destroy();
  });

  it('MJAccessBindingsDrawerController supports tablist ARIA keyboard nav, Escape-clears-search, and Tab focus trap (M2 + L11)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onClosed = vi.fn();

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: M365_ACCOUNT,
      Agents: AGENTS,
      Applications: APPS,
      Bindings: [],
      CurrentUserId: 'user-1',
      OnCommitBatch: async () => ({ Success: true }),
      OnClosed: onClosed,
    });

    const agentsTab = host.querySelector<HTMLButtonElement>('[role="tab"][data-tab="agents"]')!;
    const appsTab = host.querySelector<HTMLButtonElement>('[role="tab"][data-tab="apps"]')!;
    const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(agentsTab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(agentsTab.id);

    // ArrowRight switches to Applications tab and updates aria-labelledby
    agentsTab.focus();
    agentsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(ctrl.GetState().ActiveTab).toBe('apps');
    expect(panel.getAttribute('aria-labelledby')).toBe(appsTab.id);

    // Escape inside non-empty search input clears search instead of closing the drawer
    const searchInput = host.querySelector<HTMLInputElement>('.mj-ca-search-input')!;
    searchInput.focus();
    searchInput.value = 'crm';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(searchInput.value).toBe('');
    expect(onClosed).not.toHaveBeenCalled();

    // Shift+Tab from first focusable wraps to last focusable inside drawer (focus trap)
    const closeBtn = host.querySelector<HTMLButtonElement>('.mj-ca-close-btn')!;
    const doneBtn = host.querySelector<HTMLButtonElement>('.mj-ca-drawer-footer .mj-ca-btn--primary')!;
    closeBtn.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(doneBtn);

    ctrl.Destroy();
  });

  it('MJAccessBindingsDrawerController keeps drawer open on failed flush and surfaces invalid scope state (H3)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onClosed = vi.fn();

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: { ...M365_ACCOUNT, AvailableScopes: [] },
      Agents: AGENTS,
      Applications: [],
      Bindings: [
        {
          TargetId: 'ag-pepper',
          Kind: 'agent',
          BindingId: 'bind-corrupt',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: [],
          HasInvalidScopes: true,
        },
      ],
      CurrentUserId: 'user-1',
      OnCommitBatch: async () => ({ Success: false, ErrorMessage: 'Server rejected binding' }),
      OnClosed: onClosed,
    });

    // Corrupt scopes show explicit denied state and Reset button even when provider has 0 scopes
    expect(host.textContent).toContain('Denied');
    expect(host.textContent).toContain('Stored scope configuration is invalid');
    const resetBtn = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="select-all-scopes"]',
    )!;
    expect(resetBtn).not.toBeNull();
    resetBtn.click();

    const doneBtn = host.querySelector<HTMLButtonElement>('.mj-ca-drawer-footer .mj-ca-btn--primary')!;
    doneBtn.click();
    await vi.waitFor(() => expect(ctrl.GetState().Batcher.Status).toBe('error'));
    expect(onClosed).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Save failed');
    ctrl.Destroy();
  });

  it('MJAgentConnectedAccountsController models Paused bindings distinctly and resumes without widening scopes (M3 + H5)', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);

    const committed: Array<readonly BindingChangeOperation[]> = [];
    const rows: AgentAccountBindingRow[] = [
      {
        Account: M365_ACCOUNT,
        BindingId: 'bind-m365-paused',
        IsBound: true,
        IsEnabled: false,
        AllowedScopes: ['Mail.Read'],
      },
      {
        Account: {
          ...M365_ACCOUNT,
          AccountId: 'acct-slack',
          ProviderName: 'Slack',
          ProviderCode: 'slack',
          Label: 'Workspace',
          IdentitySummary: '@alex',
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

    // Paused binding MUST display "Paused" + "Resume" (never "Not bound"!)
    expect(host.textContent).toContain('Paused');
    expect(host.textContent).toContain('Resume');

    // Click Resume -> preserves AllowedScopes=['Mail.Read'] and sets ScopesChanged=false!
    const resumeBtn = host.querySelector<HTMLButtonElement>(
      'button[data-mj-ca-action="toggle-pause"]',
    )!;
    resumeBtn.click();

    // Save now button stays stable across countdown ticks
    const saveNowBtn = host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="save-now"]')!;
    await vi.advanceTimersByTimeAsync(250);
    expect(host.querySelector('button[data-mj-ca-action="save-now"]')).toBe(saveNowBtn);

    await vi.advanceTimersByTimeAsync(1850);
    expect(committed).toHaveLength(1);
    expect(committed[0]?.[0]).toMatchObject({
      Action: 'update',
      AccountId: 'acct-m365',
      IsEnabled: true,
      AllowedScopes: ['Mail.Read'],
      ScopesChanged: false,
    });

    ctrl.Destroy();
  });

  it('handles failed in-flight commit on account switch without chaining follow-ups and invokes OnOrphanedCommitError (M2 + L1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let releaseFirst!: () => void;
    const calls: Array<readonly BindingChangeOperation[]> = [];
    const orphanErrors: Array<{ ErrorMessage: string; Count: number }> = [];

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: M365_ACCOUNT,
      Agents: AGENTS,
      Applications: [],
      Bindings: [],
      CurrentUserId: 'user-1',
      OnCommitBatch: async (ops) => {
        calls.push(ops);
        await new Promise<void>((r) => {
          releaseFirst = r;
        });
        return { Success: false, ErrorMessage: 'Backend failed' };
      },
      OnOrphanedCommitError: (info) => {
        orphanErrors.push({ ErrorMessage: info.ErrorMessage, Count: info.Operations.length });
      },
    });

    // Bind Pepper, activate Save now via keyboard focus -> verify focus stays inside drawer (L1)
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!.click();
    const saveNowBtn = host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="save-now"]')!;
    saveNowBtn.focus();
    saveNowBtn.click();
    expect(host.contains(document.activeElement)).toBe(true);

    // Mid-save scope uncheck, then switch to another account
    host.querySelector<HTMLInputElement>('input[data-mj-ca-scope="Mail.Send"]')!.click();
    ctrl.Update({
      Account: { ...M365_ACCOUNT, AccountId: 'acct-other', ProviderName: 'Google' },
      Bindings: [],
    });

    releaseFirst();
    await vi.waitFor(() => expect(orphanErrors).toHaveLength(1));
    // Must NOT chain follow-up edits onto the failed in-flight commit!
    expect(calls).toHaveLength(1);
    expect(orphanErrors[0]?.Count).toBe(1);
    ctrl.Destroy();
  });

  it('MJAgentConnectedAccountsController drops stale rows tagged for another AgentId (M4)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const rowsForAgent1: AgentAccountBindingRow[] = [
      {
        AgentId: 'agent-1',
        Account: M365_ACCOUNT,
        BindingId: 'bind-of-agent-1',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: null,
      },
    ];

    const ctrl = new MJAgentConnectedAccountsController(host, {
      AgentId: 'agent-1',
      AgentName: 'Agent One',
      Rows: rowsForAgent1,
      OnCommitBatch: async () => ({ Success: true }),
    });
    expect(ctrl.GetState().BoundCount).toBe(1);

    // Host switches AgentId to agent-2 while accidentally still passing agent-1's stale rows
    ctrl.Update({ AgentId: 'agent-2', AgentName: 'Agent Two', Rows: rowsForAgent1 });
    expect(ctrl.GetState().TotalCount).toBe(0);
    expect(ctrl.GetState().BoundCount).toBe(0);
    expect(host.querySelector('button[data-mj-ca-action="unbind"]')).toBeNull();
    ctrl.Destroy();
  });

  it('commits second account edits even when an earlier first account save fails across A -> B -> C switches (N1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let releaseA!: () => void;
    const commits: string[] = [];
    const orphanErrors: Array<{ Count: number }> = [];

    const accA: ConnectedAccountDescriptor = { ...M365_ACCOUNT, AccountId: 'acc-A', ProviderName: 'A' };
    const accB: ConnectedAccountDescriptor = { ...M365_ACCOUNT, AccountId: 'acc-B', ProviderName: 'B' };
    const accC: ConnectedAccountDescriptor = { ...M365_ACCOUNT, AccountId: 'acc-C', ProviderName: 'C' };

    const ctrl = new MJAccessBindingsDrawerController(host, {
      Visible: true,
      Account: accA,
      Agents: AGENTS,
      Applications: [],
      Bindings: [],
      CurrentUserId: 'user-1',
      OnCommitBatch: async (ops) => {
        const accId = ops[0]?.AccountId ?? '';
        commits.push(accId);
        if (accId === 'acc-A') {
          await new Promise<void>((r) => {
            releaseA = r;
          });
          return { Success: false, ErrorMessage: 'A failed' };
        }
        return { Success: true };
      },
      OnOrphanedCommitError: (info) => {
        orphanErrors.push({ Count: info.Operations.length });
      },
    });

    // Bind on A and start flush (stays in flight)
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!.click();
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="save-now"]')!.click();

    // Switch to B while A is in flight, make an edit on B, then switch to C!
    ctrl.Update({ Account: accB, Bindings: [] });
    host.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]')!.click();
    ctrl.Update({ Account: accC, Bindings: [] });

    releaseA();
    await vi.waitFor(() => expect(orphanErrors).toHaveLength(1));
    // Both A and B committed independently, and ONLY A reported an orphaned error!
    expect(commits).toEqual(['acc-A', 'acc-B']);
    expect(orphanErrors).toHaveLength(1);
    ctrl.Destroy();
  });
});
