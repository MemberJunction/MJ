import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { ChatConversationsResource } from '../chat-conversations-resource.component.js';

const SAGE_ID = '22222222-2222-4222-8222-222222222222';

describe('ChatConversationsResource — Agent Bindings Slide-In Drawer', () => {
  function makeHarness() {
    const resource = Object.create(ChatConversationsResource.prototype) as ChatConversationsResource;
    const markForCheck = vi.fn();
    const invalidateAgent = vi.fn();
    const navigateToDriverClassOrFallback = vi.fn(async () => undefined);
    const fakeProvider = { ID: 'provider-1' };

    Object.assign(resource as unknown as Record<string, unknown>, {
      ActiveBindingsAgent: null,
      cdr: { markForCheck },
      agentPreviewData: { InvalidateAgent: invalidateAgent },
      navigateToDriverClassOrFallback,
    });
    Object.defineProperty(resource, 'ProviderToUse', {
      get: () => fakeProvider,
      configurable: true,
    });

    return { resource, markForCheck, invalidateAgent, navigateToDriverClassOrFallback, fakeProvider };
  }

  it('opens the Access & Bindings slide-in right over Chat without navigating away', () => {
    const { resource, markForCheck, navigateToDriverClassOrFallback } = makeHarness();

    resource.OnConfigureAgentBindings({ AgentID: SAGE_ID, AgentName: 'Sage' });

    expect(resource.ActiveBindingsAgent).toEqual({ AgentID: SAGE_ID, AgentName: 'Sage' });
    expect(markForCheck).toHaveBeenCalledTimes(1);
    expect(navigateToDriverClassOrFallback).not.toHaveBeenCalled();
  });

  it('clears the slide-in drawer and invalidates the hover preview cache on close', () => {
    const { resource, markForCheck, invalidateAgent, fakeProvider } = makeHarness();

    resource.OnConfigureAgentBindings({ AgentID: SAGE_ID, AgentName: 'Sage' });
    resource.OnAgentBindingsDrawerClosed();

    expect(resource.ActiveBindingsAgent).toBeNull();
    expect(invalidateAgent).toHaveBeenCalledWith(SAGE_ID, fakeProvider);
    expect(markForCheck).toHaveBeenCalledTimes(2);
  });

  it('navigates to ConnectedAccountsResource when user clicks Manage Connected Accounts inside the drawer', () => {
    const { resource, invalidateAgent, navigateToDriverClassOrFallback } = makeHarness();

    resource.OnConfigureAgentBindings({ AgentID: SAGE_ID, AgentName: 'Sage' });
    resource.OnOpenConnectedAccountsApp();

    expect(resource.ActiveBindingsAgent).toBeNull();
    expect(invalidateAgent).toHaveBeenCalledWith(SAGE_ID, expect.anything());
    expect(navigateToDriverClassOrFallback).toHaveBeenCalledWith(
      ['ConnectedAccountsResource'],
      'Connected Accounts',
      {}
    );
  });
});
