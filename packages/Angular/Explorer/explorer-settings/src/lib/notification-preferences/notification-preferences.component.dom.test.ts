import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { renderComponentFixture, queryAll, createFakeProvider, StubEmptyStateComponent, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { SharedService } from '@memberjunction/ng-shared';
import { MessagingAppEngine, UserInfoEngine } from '@memberjunction/core-entities';
import type { IMetadataProvider } from '@memberjunction/core';
import { NotificationPreferencesComponent } from './notification-preferences.component';

/**
 * DOM coverage for <mj-notification-preferences>: one card for each notification type, with a checkbox for
 * each delivery channel. Notification types and preferences come from UserInfoEngine, which is stubbed on
 * its instance. Saving goes through the Provider's transaction group, which is faked. Active chat apps come
 * from MessagingAppEngine, which is stubbed on its instance.
 */

@Component({ standalone: true, selector: 'mj-alert', template: '<ng-content></ng-content>' })
class AlertStub {
  @Input() Variant = '';
}

const agentCompletion = {
  ID: 'type-1', Name: 'Agent Completion', Description: 'An agent finished', Priority: 1, Icon: null, Color: null, AutoExpireDays: null,
  AllowUserPreference: true, DefaultInApp: true, DefaultEmail: false, DefaultSMS: false, DefaultMessaging: false,
};

/** A new preference record as the faked provider hands it out. */
function newPreference() {
  return {
    UserID: '', NotificationTypeID: '', Enabled: false,
    InAppEnabled: null as boolean | null, EmailEnabled: null as boolean | null, SMSEnabled: null as boolean | null, MessagingEnabled: null as boolean | null,
    TransactionGroup: null as unknown,
    Save: vi.fn().mockResolvedValue(true),
  };
}

function providerThatSaves(preference: ReturnType<typeof newPreference>): IMetadataProvider {
  const fake = createFakeProvider({ currentUser: { ID: 'u1' } });
  const extra = fake as unknown as { GetEntityObject: () => Promise<unknown>; CreateTransactionGroup: () => Promise<unknown> };
  extra.GetEntityObject = async () => preference;
  extra.CreateTransactionGroup = async () => ({ Submit: vi.fn().mockResolvedValue(true) });
  return fake;
}

function stubUserInfoEngine(): void {
  Object.defineProperty(UserInfoEngine.Instance, 'NotificationTypes', { get: () => [agentCompletion], configurable: true });
  Object.defineProperty(UserInfoEngine.Instance, 'NotificationPreferences', { get: () => [], configurable: true });
}

/** Makes MessagingAppEngine report these active provider names, or reject when `platformNames` is null. */
function stubChatApps(platformNames: string[] | null) {
  const configSpy = vi.spyOn(MessagingAppEngine.Instance, 'Config');
  if (platformNames === null) {
    configSpy.mockRejectedValue(new Error('Server unavailable'));
    Object.defineProperty(MessagingAppEngine.Instance, 'Apps', { get: () => [], configurable: true });
    return configSpy;
  }
  configSpy.mockResolvedValue(undefined);
  Object.defineProperty(MessagingAppEngine.Instance, 'Apps', {
    get: () => platformNames.map((name, i) => ({ ID: `app-${i}`, Status: 'Active', CommunicationProvider: name, CommunicationProviderID: `p-${i}` })),
    configurable: true,
  });
  return configSpy;
}

async function render(provider: IMetadataProvider) {
  stubUserInfoEngine();
  const fixture = renderComponentFixture(NotificationPreferencesComponent, {
    imports: [FormsModule, StubLoadingComponent, StubEmptyStateComponent, AlertStub],
    declarations: [NotificationPreferencesComponent],
    providers: [{ provide: SharedService, useValue: { CreateSimpleNotification: () => {} } }],
    inputs: { Provider: provider },
    autoDetect: true,
  });
  await fixture.whenStable();
  await new Promise((r) => setTimeout(r, 0));
  fixture.detectChanges();
  return fixture;
}

describe('NotificationPreferencesComponent (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (UserInfoEngine.Instance as unknown as Record<string, unknown>)['NotificationTypes'];
    delete (UserInfoEngine.Instance as unknown as Record<string, unknown>)['NotificationPreferences'];
    delete (MessagingAppEngine.Instance as unknown as Record<string, unknown>)['Apps'];
  });

  it('shows a Chat Apps channel next to In-App, Email and SMS when the server has a chat app', async () => {
    const config = stubChatApps(['Microsoft Teams']);
    const provider = providerThatSaves(newPreference());
    const fixture = await render(provider);
    const channels = queryAll(fixture, '.channel-checkbox span').map((e) => e.textContent?.trim());
    expect(channels).toEqual(['In-App', 'Email', 'SMS', 'Chat Apps']);
    expect(config).toHaveBeenCalledWith(false, undefined, provider);
  });

  it('hides the Chat Apps channel when the server has no chat app', async () => {
    stubChatApps([]);
    const fixture = await render(providerThatSaves(newPreference()));
    const channels = queryAll(fixture, '.channel-checkbox span').map((e) => e.textContent?.trim());
    expect(channels).toEqual(['In-App', 'Email', 'SMS']);
  });

  it('hides the Chat Apps channel when the server cannot list its chat apps', async () => {
    stubChatApps(null);
    const fixture = await render(providerThatSaves(newPreference()));
    const channels = queryAll(fixture, '.channel-checkbox span').map((e) => e.textContent?.trim());
    expect(channels).toEqual(['In-App', 'Email', 'SMS']);
  });

  it('saves the Chat Apps choice as the Messaging preference', async () => {
    stubChatApps(['Teams']);
    const preference = newPreference();
    const fixture = await render(providerThatSaves(preference));
    const chatApps = queryAll(fixture, '.channel-checkbox input')[3] as HTMLInputElement;

    chatApps.click();
    await fixture.whenStable();
    await fixture.componentInstance.save();

    expect(preference.MessagingEnabled).toBe(true);
    expect(preference.Enabled).toBe(true);
    expect(preference.Save).toHaveBeenCalledTimes(1);
  });

  it('awaits each preference Save before submitting the transaction group', async () => {
    stubChatApps(['Teams']);
    const events: string[] = [];
    const preference = newPreference();
    preference.Save = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      events.push('save-done');
      return true;
    });
    const provider = providerThatSaves(preference);
    const submit = vi.fn(async () => {
      events.push('submit');
      return true;
    });
    (provider as unknown as { CreateTransactionGroup: () => Promise<unknown> }).CreateTransactionGroup = async () => ({ Submit: submit });

    const fixture = await render(provider);
    const chatApps = queryAll(fixture, '.channel-checkbox input')[3] as HTMLInputElement;
    chatApps.click();
    await fixture.whenStable();
    await fixture.componentInstance.save();

    expect(events).toEqual(['save-done', 'submit']);
  });
});
