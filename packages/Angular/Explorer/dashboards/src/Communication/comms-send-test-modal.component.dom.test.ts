import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, type IMetadataProvider, type IRemoteOperationProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import type {
  CommsSendTestMessageOutput,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { TemplateEngineBase } from '@memberjunction/templates-base-types';
import { CommsSendTestModalComponent } from './comms-send-test-modal.component';

describe('CommsSendTestModalComponent DOM', () => {
  // The Template engine loads a dataset, which the fake provider does not serve; the modal only
  // reads its cached template list.
  beforeEach(() => {
    vi.spyOn(TemplateEngineBase.prototype, 'Config').mockResolvedValue(undefined);
    vi.spyOn(TemplateEngineBase.prototype, 'Templates', 'get').mockReturnValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function buildProvider(routeOutput: CommsSendTestMessageOutput) {
    const senders: Partial<MJCommunicationSenderEntity>[] = [
      { ID: 'sender-1', Name: 'Default Mailer', FromEmail: 'noreply@example.com', CommunicationProviderID: 'prov-sg', CredentialID: 'cred-1', IsDefault: true },
    ];
    const providers: Partial<MJCommunicationProviderEntity>[] = [
      { ID: 'prov-sg', Name: 'SendGrid', Status: 'Active', SupportsSending: true, DefaultCredentialID: 'cred-1' },
    ];
    const messageTypes: Partial<MJCommunicationProviderMessageTypeEntity>[] = [
      { ID: 'mt-email', Name: 'Email', CommunicationProviderID: 'prov-sg', Status: 'Active' },
    ];
    const fake = CreateFakeProvider({
      currentUser: { ID: 'admin-1', Name: 'Admin', Email: 'admin@example.com', Type: 'Owner' },
      runViewResults: (params: RunViewParams) => {
        switch (params.EntityName) {
          case 'MJ: Communication Senders':
            return senders;
          case 'MJ: Communication Providers':
            return providers;
          case 'MJ: Communication Provider Message Types':
            return messageTypes;
          case 'MJ: Credentials':
            return [
              { ID: 'cred-1', Name: 'SendGrid Key', IsActive: true, CredentialTypeID: 'type-sendgrid' },
              { ID: 'cred-2', Name: 'SendGrid Backup Key', IsActive: true, CredentialTypeID: 'type-sendgrid' },
              { ID: 'cred-3', Name: 'Warehouse Database', IsActive: true, CredentialTypeID: 'type-database' },
            ];
          case 'MJ: Templates':
            return [{ ID: 'tpl-1', Name: 'Welcome Template', Category: 'Onboarding' }];
          default:
            return [];
        }
      },
    }) as IMetadataProvider & Partial<IRemoteOperationProvider>;

    const routeSpy = vi.fn(async () => ({ Success: true, Output: routeOutput }));
    fake.RouteOperation = routeSpy as unknown as IRemoteOperationProvider['RouteOperation'];
    return { provider: fake, routeSpy };
  }

  it.each([true, false])('searches preview records by name only when the user may read the name (%s)', async (readable) => {
    const { provider } = buildProvider({ Success: true, Mode: 'Preview', ProviderName: 'SendGrid', MessageTypeName: 'Email', FromAddress: '', ToAddress: '' });
    const people = new EntityInfo({
      ID: 'e-people', Name: 'People',
      EntityFields: [{ ID: 'f-id', Name: 'ID', Sequence: 1, IsPrimaryKey: true }, { ID: 'f-name', Name: 'Name', Sequence: 2, IsNameField: true }],
    });
    vi.spyOn(people, 'IsFieldReadableByUser').mockImplementation((field) => readable || field !== 'Name');
    provider.Entities.push(people);
    const fixture = await RenderComponentFixture(CommsSendTestModalComponent, { inputs: { Provider: provider, Open: false } });
    const comp = fixture.componentInstance;
    const runView = vi.spyOn(provider as IMetadataProvider & IRunViewProvider, 'RunView');
    comp.SelectedPreviewEntityId = 'e-people';

    await comp.SearchPreviewRecords();

    expect(runView.mock.calls.map(([params]) => [params.EntityName, params.Fields, params.OrderBy]))
      .toEqual([['People', readable ? ['ID', 'Name'] : ['ID'], readable ? 'Name ASC' : undefined]]);
  });

  it('loads metadata when opened, previews rendered HTML/text, and sends a live test email', async () => {
    const { provider, routeSpy } = buildProvider({
      Success: true,
      Mode: 'Preview',
      ProviderName: 'SendGrid',
      MessageTypeName: 'Email',
      FromAddress: 'noreply@example.com',
      ToAddress: 'admin@example.com',
      RenderedSubject: 'Welcome Ada!',
      RenderedBody: 'Hello Ada',
      RenderedHTMLBody: '<p>Hello <strong>Ada</strong></p>',
    });

    const fixture = await RenderComponentFixture(CommsSendTestModalComponent, {
      inputs: {
        Provider: provider,
        Open: false,
        InitialTemplateId: 'tpl-1',
        InitialTemplateDataJSON: '{"FirstName":"Ada"}',
      },
    });

    const comp = fixture.componentInstance;
    comp.Open = true;
    await fixture.whenStable();
    fixture.detectChanges();

    expect(comp.ToAddress).toBe('admin@example.com');
    expect(comp.FromAddress).toBe('noreply@example.com');
    expect(comp.ContentMode).toBe('template');
    expect(comp.SelectedTemplateId).toBe('tpl-1');

    // Execute Preview
    await comp.Execute('Preview');
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith(
      'Communications.SendTestMessage',
      expect.objectContaining({
        Mode: 'Preview',
        ToAddress: 'admin@example.com',
        FromAddress: 'noreply@example.com',
        TemplateID: 'tpl-1',
        TemplateDataJSON: '{"FirstName":"Ada"}',
      }),
      expect.objectContaining({ provider }),
    );
    expect(fixture.nativeElement.textContent).toContain('Rendered Preview Ready');
    expect(fixture.nativeElement.textContent).toContain('Welcome Ada!');

    // Execute Live Send with log ID and ProviderMessageID
    routeSpy.mockResolvedValueOnce({
      Success: true,
      Output: {
        Success: true,
        Mode: 'Send',
        ProviderName: 'SendGrid',
        ToAddress: 'admin@example.com',
        ProviderMessageID: 'sg-msg-999',
        CommunicationLogID: 'log-uuid-999',
        RenderedSubject: 'Welcome Ada!',
        RenderedBody: 'Hello Ada',
      },
    });

    await comp.Execute('Send');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Test Message Sent to admin@example.com');
    expect(text).toContain('sg-msg-999');
    expect(text).toContain('Open Log');
  });

  it('offers only the sender/provider credential and others of the same credential type', async () => {
    const { provider } = buildProvider({ Success: true, Mode: 'Preview' });
    const fixture = await RenderComponentFixture(CommsSendTestModalComponent, {
      inputs: { Provider: provider, Open: false },
    });
    const comp = fixture.componentInstance;
    comp.Open = true;
    await fixture.whenStable();
    fixture.detectChanges();

    // Only the bound credential: cred-2 shares its type but is not bound to this provider.
    expect(comp.RelevantCredentials.map((c) => c.ID)).toEqual(['cred-1']);
    expect(fixture.nativeElement.textContent).not.toContain('Warehouse Database');

    comp.SelectedCredentialId = 'cred-3';
    comp.OnProviderChange();
    expect(comp.SelectedCredentialId).toBe('cred-1');

    // No sender and a provider that is not loaded: nothing is bound, so nothing can be named.
    comp.SelectedSenderId = '';
    comp.SelectedProviderId = 'prov-unknown';
    comp.OnProviderChange();
    expect(comp.CanChooseCredential).toBe(false);
    expect(comp.RelevantCredentials).toEqual([]);
    expect(comp.SelectedCredentialId).toBe('');
  });

  it('displays compliance block detail cleanly when SendTestMessage is blocked', async () => {
    const { provider } = buildProvider({
      Success: false,
      Mode: 'Send',
      ProviderName: 'SendGrid',
      ComplianceBlocked: true,
      ComplianceReason: 'Active Admin Block suppression',
      ErrorMessage: 'Active Admin Block suppression',
    });

    const fixture = await RenderComponentFixture(CommsSendTestModalComponent, {
      inputs: {
        Provider: provider,
        Open: false,
      },
    });
    const comp = fixture.componentInstance;
    comp.Open = true;
    await fixture.whenStable();
    comp.CheckComplianceGate = true;
    await comp.Execute('Send');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Blocked by Compliance Gate');
    expect(text).toContain('Active Admin Block suppression');
  });
});
