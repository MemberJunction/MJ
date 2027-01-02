import { createRef } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentAccountBindingRow,
  BindingChangeOperation,
  BindingTargetDescriptor,
  ConnectedAccountDescriptor,
  TargetBindingState,
} from '@memberjunction/connected-accounts-core';
import {
  MJAccessBindingsDrawer,
  type MJAccessBindingsDrawerHandle,
  MJAgentConnectedAccountsPanel,
  type MJAgentConnectedAccountsPanelHandle,
} from '../index.js';

const M365_ACCOUNT: ConnectedAccountDescriptor = {
  AccountId: 'acct-m365',
  ProviderName: 'Microsoft 365',
  ProviderCode: 'microsoft365',
  Label: 'Work',
  IdentitySummary: 'alex.morgan@northstar.example',
  Status: 'Connected',
  AvailableScopes: [
    { Scope: 'Mail.Read', Label: 'Mail (Read Only)' },
    { Scope: 'Mail.Send', Label: 'Mail (Send)' },
    { Scope: 'Calendars.ReadWrite', Label: 'Calendar (Read & Write)' },
  ],
};

const AGENTS: BindingTargetDescriptor[] = [
  {
    Id: 'agent-pepper',
    Kind: 'agent',
    Name: 'Pepper',
    Subtitle: 'Personal Executive Assistant',
    IsPersonal: true,
    OwnerUserId: 'user-1',
    ActionNames: ['Send Mail', 'Read Calendar'],
  },
  {
    Id: 'agent-sql',
    Kind: 'agent',
    Name: 'SQL Query Optimizer',
    Subtitle: 'Reviews execution plans',
    IsPersonal: false,
  },
];

describe('@memberjunction/connected-accounts-react (L1R)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('mounts MJAccessBindingsDrawer via L1 controller and batches rapid edits into one commit', async () => {
    vi.useFakeTimers();
    const committedBatches: Array<readonly BindingChangeOperation[]> = [];
    const onCommit = vi.fn(async (ops: readonly BindingChangeOperation[]) => {
      committedBatches.push(ops);
      return { Success: true };
    });
    const drawerRef = createRef<MJAccessBindingsDrawerHandle>();

    const initialBindings: TargetBindingState[] = [
      {
        AccountId: 'acct-m365',
        TargetId: 'agent-pepper',
        Kind: 'agent',
        BindingId: 'bind-pepper',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: null,
      },
    ];

    const { container, unmount } = render(
      <MJAccessBindingsDrawer
        ref={drawerRef}
        Visible={true}
        Account={M365_ACCOUNT}
        Agents={AGENTS}
        Applications={[]}
        Bindings={initialBindings}
        CurrentUserId="user-1"
        DebounceMs={2000}
        OnCommitBatch={onCommit}
      />,
    );

    expect(container.querySelector('.mj-ca-drawer-title')?.textContent).toContain(
      'Access & Bindings — Microsoft 365',
    );
    expect(container.textContent).toContain('BOUND (1)');
    expect(container.textContent).toContain('Show 1 other agent');

    // Uncheck two scopes rapidly — zero immediate network calls
    const firstBatch = container.querySelectorAll<HTMLInputElement>(
      'input[data-mj-ca-action="toggle-scope"]',
    );
    expect(firstBatch.length).toBe(3);
    fireEvent.click(firstBatch[0]!);
    const secondBatch = container.querySelectorAll<HTMLInputElement>(
      'input[data-mj-ca-action="toggle-scope"]',
    );
    fireEvent.click(secondBatch[1]!);
    expect(onCommit).not.toHaveBeenCalled();
    expect(drawerRef.current?.GetState()?.Batcher.PendingChangeCount).toBe(2);

    // Advance 2,000ms debounce timer -> single batched commit
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2050);
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(committedBatches[0]).toHaveLength(1);
    expect(committedBatches[0]?.[0]?.AllowedScopes).toEqual(['Calendars.ReadWrite']);

    unmount();
  });

  it('mounts MJAgentConnectedAccountsPanel via L1 controller, supports Bind/Flush, and ignores stale rows on AgentId switch', async () => {
    const onCommit = vi.fn(async () => ({ Success: true }));
    const panelRef = createRef<MJAgentConnectedAccountsPanelHandle>();
    const rowsForPepper: AgentAccountBindingRow[] = [
      {
        AgentId: 'agent-pepper',
        Account: M365_ACCOUNT,
        BindingId: null,
        IsBound: false,
        IsEnabled: true,
        AllowedScopes: null,
      },
    ];

    const { container, rerender, unmount } = render(
      <MJAgentConnectedAccountsPanel
        ref={panelRef}
        AgentId="agent-pepper"
        AgentName="Pepper"
        Rows={rowsForPepper}
        DebounceMs={2000}
        OnCommitBatch={onCommit}
      />,
    );

    expect(container.textContent).toContain('Connected Accounts for Pepper');
    const bindBtn = container.querySelector<HTMLButtonElement>('button[data-mj-ca-action="bind"]');
    expect(bindBtn).not.toBeNull();
    fireEvent.click(bindBtn!);
    expect(panelRef.current?.GetState()?.Batcher.PendingOperationCount).toBe(1);

    // Rerender switching to agent-two while still passing agent-pepper's stale rows:
    // pending edit on agent-pepper flushes cleanly, and stale rows are dropped for agent-two!
    await act(async () => {
      rerender(
        <MJAgentConnectedAccountsPanel
          ref={panelRef}
          AgentId="agent-two"
          AgentName="Agent Two"
          Rows={rowsForPepper}
          DebounceMs={2000}
          OnCommitBatch={onCommit}
        />,
      );
      await Promise.resolve();
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(panelRef.current?.GetState()?.AgentId).toBe('agent-two');
    expect(panelRef.current?.GetState()?.TotalCount).toBe(0);

    unmount();
  });
});
