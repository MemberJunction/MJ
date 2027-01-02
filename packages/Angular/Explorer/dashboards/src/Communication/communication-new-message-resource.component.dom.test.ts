import { afterEach, describe, expect, it } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationService } from '@memberjunction/ng-shared';
import type { MJNotificationService } from '@memberjunction/ng-notifications';
import type {
  MJCommunicationBaseMessageTypeEntity,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJTemplateEntityExtended,
} from '@memberjunction/core-entities';
import { CommunicationsNewMessageResource } from './communication-new-message-resource.component';

/** The private payload builder, reached for assertions on the exact action parameters. */
interface ActionParamBuilder {
  buildActionParams(previewOnly: boolean): Record<string, string>;
}

/** The composer with URL syncing switched off: there is no tab to write query params to here. */
class TestableComposer extends CommunicationsNewMessageResource {
  protected override UpdateQueryParams(_params: Record<string, string | null>): void {
    // no tab in a unit test
  }
}

afterEach(() => {
  TestBed.resetTestingModule();
});

function createComposer(): CommunicationsNewMessageResource {
  const cdr = { detectChanges: () => undefined, markForCheck: () => undefined } as unknown as ChangeDetectorRef;
  const notifications = { CreateSimpleNotification: () => undefined } as unknown as MJNotificationService;
  TestBed.configureTestingModule({ providers: [{ provide: NavigationService, useValue: {} }] });
  const comp = TestBed.runInInjectionContext(() => new TestableComposer(cdr, notifications));
  comp.Providers = [{ ID: 'prov-1', Name: 'SendGrid' } as MJCommunicationProviderEntity];
  comp.MessageTypes = [
    { ID: 'mt-1', Name: 'Email', CommunicationProviderID: 'prov-1', CommunicationBaseMessageTypeID: 'base-email' },
  ] as MJCommunicationProviderMessageTypeEntity[];
  comp.BaseMessageTypes = [{ ID: 'base-email', Type: 'Email' }] as MJCommunicationBaseMessageTypeEntity[];
  comp.Senders = [
    {
      ID: 'sender-1',
      Name: 'Newsletter',
      FromEmail: 'news@example.com',
      FromName: null,
      FromPhone: null,
      EnforcementMode: 'Enforce',
      CommunicationProviderID: 'prov-1',
      IsDefault: true,
    },
  ] as CommunicationsNewMessageResource['Senders'];
  comp.AudienceSource = { kind: 'list', listId: 'list-1' } as CommunicationsNewMessageResource['AudienceSource'];
  comp.RecipientField = 'Email';
  comp.SelectedProviderID = 'prov-1';
  comp.SelectedMessageTypeID = 'mt-1';
  comp.FromAddress = 'ops@example.com';
  comp.Subject = 'Hello';
  comp.Body = 'Plain body';
  return comp;
}

function paramsOf(comp: CommunicationsNewMessageResource, previewOnly = false): Record<string, string> {
  return (comp as unknown as ActionParamBuilder).buildActionParams(previewOnly);
}

/** The retained direct-provider payload builder, which the composer no longer reaches. */
interface DirectParamBuilder {
  appendDirectProviderParams(params: Record<string, string>, previewOnly: boolean): void;
}

function withoutDefaultSender(comp: CommunicationsNewMessageResource): CommunicationsNewMessageResource {
  comp.Senders = comp.Senders.map((s) => ({ ...s, IsDefault: false }));
  return comp;
}

describe('CommunicationsNewMessageResource — compliance gate (message class vs. sender)', () => {
  it('defaults to Marketing and always uses the compliance pipeline', () => {
    const comp = createComposer();
    expect(comp.MessageClass).toBe('Marketing');
    expect(comp.MessageClassRequiresPipeline).toBe(true);
    expect(comp.IsEnvelopePipelineActive).toBe(true);
  });

  it.each(['Marketing', 'Operational', 'Transactional'])(
    'blocks a %s send and says why when no Sender is selected and none is the default',
    (cls) => {
      const comp = withoutDefaultSender(createComposer());
      comp.OnMessageClassChange(cls);
      expect(comp.IsEnvelopePipelineActive).toBe(true);
      expect(comp.IsSenderRequiredButMissing).toBe(true);
      expect(comp.CanSend).toBe(false);
      expect(comp.SendBlockedReason).toContain(cls);
      expect(comp.SendBlockedReason).toContain('Sender');
    },
  );

  it.each(['Marketing', 'Operational', 'Transactional'])(
    'sends MessageClass and the envelope params for a %s send, never the direct payload',
    (cls) => {
      const comp = createComposer();
      comp.OnMessageClassChange(cls);
      comp.SelectedSenderID = 'sender-1';
      expect(comp.SendBlockedReason).toBeNull();
      expect(comp.CanSend).toBe(true);
      const params = paramsOf(comp);
      expect(params['MessageClass']).toBe(cls);
      expect(params['SenderID']).toBe('sender-1');
      expect(params['IsDryRun']).toBe('false');
      expect(params['ChannelID']).toBe('base-email');
    },
  );

  it('allows a send with no Sender selected when an active default sender exists', () => {
    const comp = createComposer();
    expect(comp.DefaultSender?.ID).toBe('sender-1');
    expect(comp.SendBlockedReason).toBeNull();
    expect(comp.CanSend).toBe(true);
    const params = paramsOf(comp);
    expect(params['MessageClass']).toBe('Marketing');
    expect(params['SenderID']).toBeUndefined();
  });

  it('ignores a message class that is not in the value list', () => {
    const comp = createComposer();
    comp.OnMessageClassChange('Bogus');
    expect(comp.MessageClass).toBe('Marketing');
  });
});

describe('CommunicationsNewMessageResource — body content', () => {
  it('carries HTMLBody in the retained direct-provider payload, and omits it when blank', () => {
    const comp = createComposer();
    const direct = comp as unknown as DirectParamBuilder;
    comp.HTMLBody = '<p>Hi</p>';
    const withHtml: Record<string, string> = {};
    direct.appendDirectProviderParams(withHtml, false);
    expect(withHtml['Body']).toBe('Plain body');
    expect(withHtml['HTMLBody']).toBe('<p>Hi</p>');
    expect(withHtml['ProviderName']).toBe('SendGrid');

    comp.HTMLBody = '   ';
    const withoutHtml: Record<string, string> = {};
    direct.appendDirectProviderParams(withoutHtml, false);
    expect(withoutHtml['HTMLBody']).toBeUndefined();
  });

  it('requires a Body or an HTML Body: a subject alone is not enough', () => {
    const comp = createComposer();
    comp.SelectedSenderID = 'sender-1';
    comp.Body = '';
    expect(comp.CanSend).toBe(false);
    comp.HTMLBody = '<p>Hi</p>';
    expect(comp.CanSend).toBe(true);
    const params = paramsOf(comp);
    expect(params['Body']).toBe('');
    expect(params['HTMLBody']).toBe('<p>Hi</p>');
  });

  it('sends TemplateID and no body at all when a template is chosen, even with stale custom text', () => {
    const comp = createComposer();
    comp.SelectedSenderID = 'sender-1';
    comp.Templates = [{ ID: 'tpl-1', Name: 'Welcome', Content: [] } as unknown as MJTemplateEntityExtended];
    comp.HTMLBody = '<p>stale</p>';
    comp.OnContentModeChange('template');
    comp.SelectedTemplateID = 'tpl-1';
    expect(comp.CanSend).toBe(true);
    const params = paramsOf(comp);
    expect(params['TemplateID']).toBe('tpl-1');
    expect(params['Body']).toBeUndefined();
    expect(params['HTMLBody']).toBeUndefined();
  });
});

describe('CommunicationsNewMessageResource — InitialTemplateId', () => {
  /** Stands in for the end of the reference-data load. */
  interface LoadState {
    referenceDataLoaded: boolean;
  }

  it('holds a template that arrives before the reference data, without touching the form', () => {
    const comp = createComposer();
    comp.InitialTemplateId = 'tpl-9';
    expect(comp.InitialTemplateId).toBe('tpl-9');
    expect(comp.ContentMode).toBe('custom');
    expect(comp.SelectedTemplateID).toBeNull();
  });

  it('selects the template at once when the reference data is already loaded', () => {
    const comp = createComposer();
    (comp as unknown as LoadState).referenceDataLoaded = true;
    comp.InitialTemplateId = 'tpl-9';
    expect(comp.ContentMode).toBe('template');
    expect(comp.SelectedTemplateID).toBe('tpl-9');
  });

  it('keeps ApplyTemplateSelection working', () => {
    const comp = createComposer();
    comp.ApplyTemplateSelection('tpl-3');
    expect(comp.ContentMode).toBe('template');
    expect(comp.SelectedTemplateID).toBe('tpl-3');
  });
});

describe('CommunicationsNewMessageResource — audience skip reasons', () => {
  interface SkipReasonHelpers {
    parseSkippedRecords(raw: unknown): Array<{ Reason: string }>;
    groupSkippedByReason(records: Array<{ Reason: string }>): Array<{ Reason: string; Label: string; Count: number }>;
  }

  it('parses and groups PRINCIPAL_INELIGIBLE alongside existing skip reasons', () => {
    const comp = createComposer();
    const helpers = comp as unknown as SkipReasonHelpers;
    const parsed = helpers.parseSkippedRecords([
      { RecordID: 'r1', Reason: 'EXCLUDED_BY_SOURCE' },
      { RecordID: 'r2', Reason: 'PRINCIPAL_INELIGIBLE' },
      { RecordID: 'r3', Reason: 'PRINCIPAL_INELIGIBLE' },
      { RecordID: 'r4', Reason: 'MISSING_RECIPIENT_FIELD' },
      { RecordID: 'r5', Reason: 'UNKNOWN_REASON' },
    ]);
    expect(parsed).toEqual([
      { Reason: 'EXCLUDED_BY_SOURCE' },
      { Reason: 'PRINCIPAL_INELIGIBLE' },
      { Reason: 'PRINCIPAL_INELIGIBLE' },
      { Reason: 'MISSING_RECIPIENT_FIELD' },
    ]);
    const grouped = helpers.groupSkippedByReason(parsed);
    expect(grouped).toEqual([
      { Reason: 'EXCLUDED_BY_SOURCE', Label: 'Excluded by holdout source', Count: 1 },
      { Reason: 'PRINCIPAL_INELIGIBLE', Label: 'Principal ineligible', Count: 2 },
      { Reason: 'MISSING_RECIPIENT_FIELD', Label: 'Missing Email', Count: 1 },
    ]);
  });
});
