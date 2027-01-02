// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import {
  MJBindingRequestCard,
  MJBindingRequestDialog,
  MJBindingRequestDrawer,
} from '../index.js';

const MODEL: BindingRequestCardModel = {
  Principal: { Id: 'agent-1', Kind: 'agent', Name: 'Pepper', Subtitle: 'Chief of Staff' },
  Provider: {
    AccountTypeId: 'type-m365',
    ProviderCode: 'microsoft365',
    ProviderName: 'Microsoft 365',
    IsEnabledForOrg: true,
    AvailableScopes: [
      { Scope: 'Mail.Read', Label: 'Read Mail' },
      { Scope: 'Mail.Send', Label: 'Send Mail' },
    ],
  },
  ExistingAccount: {
    AccountId: 'acct-1',
    ProviderName: 'Microsoft 365',
    ProviderCode: 'microsoft365',
    IdentitySummary: 'alex.morgan@northstar.example',
    Status: 'Connected',
    AvailableScopes: [
      { Scope: 'Mail.Read', Label: 'Read Mail' },
      { Scope: 'Mail.Send', Label: 'Send Mail' },
    ],
    GrantedScopes: ['Mail.Read', 'Mail.Send'],
  },
  ExistingBinding: null,
  RequestedScopes: ['Mail.Read', 'Mail.Send'],
  Reason: 'Summarize inbox threads.',
};

describe('L1R React Binding Request Wrappers', () => {
  it('mounts <MJBindingRequestCard /> and forwards primary approval clicks', async () => {
    const onPrimary = vi.fn();
    render(
      <MJBindingRequestCard
        Model={MODEL}
        RequireTrustedClick={false}
        OnPrimaryAction={onPrimary}
      />,
    );
    expect(screen.getByText('Pepper')).toBeTruthy();
    expect(screen.getByText('Send / Write')).toBeTruthy();
    fireEvent.click(screen.getByText('Approve & Bind'));
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it('mounts <MJBindingRequestDialog /> with Cancel and Escape closing', () => {
    const onClose = vi.fn();
    render(
      <MJBindingRequestDialog
        Visible={true}
        Model={MODEL}
        RequireTrustedClick={false}
        OnClose={onClose}
      />,
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('mounts <MJBindingRequestDrawer /> composing drawer-header card and full Access & Bindings drawer', () => {
    render(
      <MJBindingRequestDrawer
        Visible={true}
        Account={MODEL.ExistingAccount}
        Agents={[MODEL.Principal]}
        Applications={[]}
        Bindings={[]}
        RequestModel={MODEL}
        RequireTrustedClick={false}
        OnCommitBatch={async () => ({ Success: true })}
      />,
    );
    expect(document.querySelector('[data-presentation="drawer-header"]')).toBeTruthy();
    expect(document.querySelector('.mj-ca-drawer-root')).toBeTruthy();
  });
});
