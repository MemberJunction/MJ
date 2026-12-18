import { SimpleChange } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider, RunViewParams } from '@memberjunction/core';
import type {
  CommsSendTestMessageOutput,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CommsSendTestModalComponent } from './comms-send-test-modal.component';

describe('CommsSendTestModalComponent DOM', () => {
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
            return [{ ID: 'cred-1', Name: 'SendGrid Key', IsActive: true, CredentialType: 'API Key' }];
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
    await comp.ngOnChanges({ Open: new SimpleChange(false, true, false) });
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
    await comp.ngOnChanges({ Open: new SimpleChange(false, true, false) });
    comp.CheckComplianceGate = true;
    await comp.Execute('Send');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Blocked by Compliance Gate');
    expect(text).toContain('Active Admin Block suppression');
  });
});
