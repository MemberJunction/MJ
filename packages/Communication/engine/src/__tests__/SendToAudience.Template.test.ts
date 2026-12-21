/**
 * Templated audience sends, with the dispatcher unmocked: `SendToAudience` hands the template to
 * `CommunicationEngine.Send` by reference and the dispatcher renders it for each recipient. Only
 * the template engine is faked (a `{{ path }}` substituter), so what the provider receives is what
 * a recipient would get.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, type UserInfo } from '@memberjunction/core';
import { CommunicationEngineBase, type ProcessedMessage } from '@memberjunction/communication-types';

interface FakeContent {
  ID: string;
  Type: string | null;
  TemplateText: string | null;
  Priority: number;
  IsActive: boolean;
}
interface FakeTemplate {
  ID: string;
  Name: string;
  IsActive: boolean;
  Content: FakeContent[];
}
interface RenderCall {
  Type: string | null;
  Data: Record<string, unknown>;
  Autoescape: boolean | undefined;
  UserID: string | undefined;
}

const templateState = vi.hoisted(() => ({
  templates: [] as FakeTemplate[],
  renderCalls: [] as RenderCall[],
  failRenderFor: undefined as string | undefined,
}));

vi.mock('@memberjunction/templates', () => {
  const lookup = (data: Record<string, unknown>, path: string): unknown =>
    path.split('.').reduce<unknown>(
      (value, key) => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined),
      data,
    );
  const instance = {
    Loaded: true,
    Config: async () => undefined,
    FindTemplateByID: (id: string) => templateState.templates.find((t) => t.ID.toLowerCase() === id.toLowerCase()),
    FindTemplate: (name: string) => templateState.templates.find((t) => t.Name.toLowerCase() === name.trim().toLowerCase()),
    RenderTemplate: async (
      _template: FakeTemplate,
      content: FakeContent,
      data: Record<string, unknown>,
      _skipValidation?: boolean,
      _suppressWarnings?: boolean,
      options?: { autoescape?: boolean; ContextUser?: UserInfo },
    ) => {
      templateState.renderCalls.push({
        Type: content.Type,
        Data: data,
        Autoescape: options?.autoescape,
        UserID: options?.ContextUser?.ID,
      });
      if (templateState.failRenderFor && String(lookup(data, 'WorkEmail')) === templateState.failRenderFor) {
        return { Success: false, Output: null, Message: 'unknown filter: shout' };
      }
      const output = (content.TemplateText ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, path: string) =>
        String(lookup(data, path) ?? ''),
      );
      return { Success: true, Output: output, Message: '' };
    },
  };
  return { TemplateEngineServer: { Instance: instance } };
});

import { FakeCommsDb } from './helpers/FakeCommsDb';
import { FakeSendProvider, IDS, InstallCommsEngine, SeedSender } from './helpers/CommsDispatchHarness';
import { CommunicationEngine } from '../Engine';
import { SendToAudience, SendToAudienceInputError } from '../SendToAudience';
import { TEMPLATE_RENDER_FAILED_REASON } from '../PayloadTemplateRenderer';

const TEMPLATE_ID = '90000001-aaaa-4aaa-8aaa-000000000001';
const LIST_ID = '70000001-aaaa-4aaa-8aaa-000000000099';
const ADA_ID = '80000001-aaaa-4aaa-8aaa-000000000001';
const GRACE_ID = '80000001-aaaa-4aaa-8aaa-000000000002';

function content(overrides: Partial<FakeContent>): FakeContent {
  return { ID: `c-${Math.random()}`, Type: 'Text', TemplateText: '', Priority: 1, IsActive: true, ...overrides };
}

function seedTemplate(contents: FakeContent[], overrides: Partial<FakeTemplate> = {}): void {
  templateState.templates = [{ ID: TEMPLATE_ID, Name: 'Welcome Series', IsActive: true, Content: contents, ...overrides }];
}

interface Fixture {
  SendProvider: FakeSendProvider;
  Db: FakeCommsDb;
  Send: (over?: Partial<Parameters<typeof SendToAudience>[0]>) => ReturnType<typeof SendToAudience>;
}

function installFixture(): Fixture {
  const db = new FakeCommsDb();
  const sendProvider = new FakeSendProvider();
  const users = InstallCommsEngine(db);
  SeedSender(db);

  const contactsEntity = new EntityInfo({
    ID: IDS.ContactsEntity,
    Name: 'Contacts',
    Status: 'Active',
    EntityFields: [
      { ID: 'f-id', EntityID: IDS.ContactsEntity, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
      { ID: 'f-email', EntityID: IDS.ContactsEntity, Name: 'WorkEmail', IsPrimaryKey: false, Type: 'nvarchar' },
      { ID: 'f-first', EntityID: IDS.ContactsEntity, Name: 'FirstName', IsPrimaryKey: false, Type: 'nvarchar' },
      { ID: 'f-last', EntityID: IDS.ContactsEntity, Name: 'LastName', IsPrimaryKey: false, Type: 'nvarchar' },
      { ID: 'f-salary', EntityID: IDS.ContactsEntity, Name: 'Salary', IsPrimaryKey: false, Type: 'nvarchar' },
    ],
  } as never);
  const dbProvider = CommunicationEngineBase.Instance.ProviderToUse;
  Object.assign(dbProvider, {
    Entities: [contactsEntity],
    EntityByName: (n: string) => (n === 'Contacts' ? contactsEntity : undefined),
    EntityByID: (id: string) => (id.toLowerCase() === IDS.ContactsEntity.toLowerCase() ? contactsEntity : undefined),
  });
  vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
    { ID: IDS.ChannelEmail, Type: 'Email' } as never,
  ]);
  vi.spyOn(CommunicationEngineBase.Instance, 'Metadata', 'get').mockReturnValue({
    EntityCommunicationMessageTypes: [],
    EntityCommunicationFields: [],
  } as never);
  vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
    { ID: 'p-contacts', EntityID: IDS.ContactsEntity, Status: 'Active', DriverClass: 'DefaultCommunicationPrincipal' } as never,
  ]);
  vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
  vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(sendProvider.AsProvider());

  db.Seed('Contacts', { ID: ADA_ID, WorkEmail: 'ada@example.test', FirstName: 'Ada', LastName: 'Lovelace', Salary: 'salary-ada-91000' });
  db.Seed('Contacts', { ID: GRACE_ID, WorkEmail: 'grace@example.test', FirstName: 'Grace', LastName: 'Hopper', Salary: 'salary-grace-88000' });
  db.Seed('MJ: Lists', { ID: LIST_ID, Name: 'Test Audience', EntityID: IDS.ContactsEntity });
  db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: ADA_ID, Status: 'Active' });
  db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: GRACE_ID, Status: 'Active' });

  const send: Fixture['Send'] = (over = {}) =>
    SendToAudience({
      Source: { kind: 'list', listId: LIST_ID },
      RecipientField: 'WorkEmail',
      Envelope: { SenderID: IDS.Sender, ProviderID: IDS.Provider, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
      Payload: { Subject: 'Welcome' },
      TemplateID: TEMPLATE_ID,
      ContextUser: users.CallerUser,
      Provider: dbProvider,
      ...over,
    });
  return { SendProvider: sendProvider, Db: db, Send: send };
}

function deliveredTo(provider: FakeSendProvider, address: string): ProcessedMessage {
  const message = provider.Delivered.find((m) => m.To === address);
  if (!message) {
    throw new Error(`nothing delivered to ${address}`);
  }
  return message;
}

describe('SendToAudience with a TemplateID -> CommunicationEngine.Send', () => {
  beforeEach(() => {
    templateState.templates = [];
    templateState.renderCalls = [];
    templateState.failRenderFor = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the template for each recipient with that recipient\'s record, never sending template source', async () => {
    const fx = installFixture();
    seedTemplate([
      content({ Type: 'Text', TemplateText: 'Hello {{ FirstName }}, leave: {{ UnsubscribeUrl }}' }),
      content({ Type: 'HTML', TemplateText: '<p>Hello {{ Recipient.FirstName }}</p><a href="{{ UnsubscribeUrl }}">leave</a>' }),
    ]);

    const res = await fx.Send();

    expect(res.SendResult?.QueuedCount).toBe(2);
    const ada = deliveredTo(fx.SendProvider, 'ada@example.test');
    const grace = deliveredTo(fx.SendProvider, 'grace@example.test');
    expect(ada.ProcessedBody).toContain('Hello Ada, leave: ');
    expect(grace.ProcessedBody).toContain('Hello Grace, leave: ');
    expect(ada.ProcessedHTMLBody).toContain('<p>Hello Ada</p>');
    expect(grace.ProcessedHTMLBody).toContain('<p>Hello Grace</p>');
    for (const message of [ada, grace]) {
      expect(`${message.ProcessedBody}${message.ProcessedHTMLBody}`).not.toContain('{{');
      expect(message.ProcessedSubject).toBe('Welcome');
    }
    // The unsubscribe link is the recipient's own live link, different for each of them.
    const adaLink = /leave: (\S+)/.exec(ada.ProcessedBody)?.[1] ?? '';
    const graceLink = /leave: (\S+)/.exec(grace.ProcessedBody)?.[1] ?? '';
    expect(adaLink).toContain('/unsubscribe/');
    expect(graceLink).toContain('/unsubscribe/');
    expect(adaLink).not.toBe(graceLink);
    expect(ada.ProcessedHTMLBody).toContain(`href="${adaLink}"`);
  });

  it('renders plain text unescaped and HTML escaped, as the calling user', async () => {
    const fx = installFixture();
    seedTemplate([
      content({ Type: 'Text', TemplateText: 'Hi {{ FirstName }}' }),
      content({ Type: 'HTML', TemplateText: '<p>Hi {{ FirstName }}</p>' }),
    ]);
    await fx.Send();
    const text = templateState.renderCalls.filter((c) => c.Type === 'Text');
    const html = templateState.renderCalls.filter((c) => c.Type === 'HTML');
    expect(text).toHaveLength(2);
    expect(html).toHaveLength(2);
    expect(text.every((c) => c.Autoescape === false)).toBe(true);
    expect(html.every((c) => c.Autoescape === true)).toBe(true);
    expect(templateState.renderCalls.every((c) => c.UserID === IDS.CallerUser)).toBe(true);
  });

  it('never lets a second HTML content row become the plain-text body', async () => {
    const fx = installFixture();
    seedTemplate([
      content({ Type: 'HTML', TemplateText: '<p>Primary {{ FirstName }}</p>', Priority: 1 }),
      content({ Type: 'HTML', TemplateText: '<div>Alternate {{ FirstName }}</div>', Priority: 2 }),
    ]);

    await fx.Send();

    const ada = deliveredTo(fx.SendProvider, 'ada@example.test');
    expect(ada.ProcessedHTMLBody).toContain('<p>Primary Ada</p>');
    expect(ada.ProcessedHTMLBody).not.toContain('Alternate');
    expect(ada.ProcessedBody).not.toContain('<');
    expect(ada.ProcessedBody).not.toContain('Alternate');
    expect(templateState.renderCalls.every((c) => c.Type === 'HTML')).toBe(true);
  });

  it('uses the highest-priority active content and ignores inactive rows', async () => {
    const fx = installFixture();
    seedTemplate([
      content({ Type: 'Text', TemplateText: 'Retired {{ FirstName }}', Priority: 0, IsActive: false }),
      content({ Type: 'Text', TemplateText: 'Second {{ FirstName }}', Priority: 5 }),
      content({ Type: 'Text', TemplateText: 'First {{ FirstName }}', Priority: 2 }),
    ]);
    await fx.Send();
    expect(deliveredTo(fx.SendProvider, 'ada@example.test').ProcessedBody).toContain('First Ada');
  });

  it('sends an explicit body as given and renders only the other part from the template', async () => {
    const fx = installFixture();
    seedTemplate([
      content({ Type: 'Text', TemplateText: 'Template text {{ FirstName }}' }),
      content({ Type: 'HTML', TemplateText: '<p>Template html {{ FirstName }}</p>' }),
    ]);
    await fx.Send({ Payload: { Body: 'Typed by the author' } });
    const ada = deliveredTo(fx.SendProvider, 'ada@example.test');
    expect(ada.ProcessedBody).toContain('Typed by the author');
    expect(ada.ProcessedBody).not.toContain('Template text');
    expect(ada.ProcessedHTMLBody).toContain('<p>Template html Ada</p>');
    // No Subject was given, so the template's name is used, as the test-send operation does.
    expect(ada.ProcessedSubject).toBe('Welcome Series');
  });

  it('fails only the recipient whose render fails, and records why on the log', async () => {
    const fx = installFixture();
    seedTemplate([content({ Type: 'Text', TemplateText: 'Hello {{ FirstName }}' })]);
    templateState.failRenderFor = 'grace@example.test';

    const res = await fx.Send();

    expect(fx.SendProvider.Delivered.map((m) => m.To)).toEqual(['ada@example.test']);
    const failed = res.SendResult?.Outcomes?.filter((o) => o.Status === 'Failed') ?? [];
    expect(failed).toHaveLength(1);
    expect(failed[0].Reason).toBe(TEMPLATE_RENDER_FAILED_REASON);
    expect(failed[0].Detail).toContain('unknown filter: shout');
    const failedLog = fx.Db.Rows('MJ: Communication Logs').find((l) => l.Status === 'Failed');
    expect(failedLog?.ErrorMessage).toContain('unknown filter: shout');
  });

  it('hands the template only the record fields it references, not the whole row', async () => {
    const fx = installFixture();
    seedTemplate([content({ Type: 'Text', TemplateText: 'Hello {{ FirstName }}' })]);

    await fx.Send();

    const contactReads = fx.Db.RunViewCalls.filter((c) => c.EntityName === 'Contacts' && c.ResultType === 'simple' && c.Fields);
    expect(contactReads.some((c) => c.Fields?.includes('FirstName') && !c.Fields.includes('Salary'))).toBe(true);
    expect(templateState.renderCalls.length).toBeGreaterThan(0);
    for (const call of templateState.renderCalls) {
      expect(call.Data['FirstName']).toBeDefined();
      expect(JSON.stringify(call.Data)).not.toContain('salary-');
    }
  });

  it('does not copy unreferenced record fields into the log of a scheduled send', async () => {
    const fx = installFixture();
    seedTemplate([content({ Type: 'Text', TemplateText: 'Hello {{ FirstName }}' })]);

    await fx.Send({
      Envelope: {
        SenderID: IDS.Sender, ProviderID: IDS.Provider, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational',
        ScheduledAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    const pending = fx.Db.Rows('MJ: Communication Logs').filter((l) => l.Status === 'Pending');
    expect(pending).toHaveLength(2);
    const stored = pending.map((l) => String(l.DeferredPayload ?? '')).join('\n');
    expect(stored).toContain('Ada');
    expect(stored).not.toContain('salary-');
    expect(stored).not.toContain('Lovelace');
  });

  it('keeps the fields an embedded template references', async () => {
    const fx = installFixture();
    templateState.templates = [
      { ID: TEMPLATE_ID, Name: 'Welcome Series', IsActive: true, Content: [content({ Type: 'Text', TemplateText: 'Hi {% template "Signature Block" %}' })] },
      { ID: 'tpl-sig', Name: 'Signature Block', IsActive: true, Content: [content({ Type: 'Text', TemplateText: 'for {{ LastName }}' })] },
    ];

    await fx.Send();

    expect(templateState.renderCalls[0].Data['LastName']).toBeDefined();
    expect(JSON.stringify(templateState.renderCalls[0].Data)).not.toContain('salary-');
  });

  it.each([
    ['an unknown template', () => undefined, /not found/],
    ['an inactive template', () => seedTemplate([content({ TemplateText: 'x' })], { IsActive: false }), /not active/],
    [
      'a template with no active Text or HTML content',
      () => seedTemplate([content({ Type: 'HTML', TemplateText: '<p>old</p>', IsActive: false }), content({ Type: 'SMS', TemplateText: 'x' })]),
      /no active Text or HTML content/,
    ],
  ])('rejects %s before resolving the audience or sending anything', async (_label, seed, expected) => {
    const fx = installFixture();
    seed();
    const attempt = fx.Send();
    await expect(attempt).rejects.toBeInstanceOf(SendToAudienceInputError);
    await expect(attempt).rejects.toMatchObject({ ParameterName: 'TemplateID', message: expect.stringMatching(expected) });
    expect(fx.SendProvider.Attempts).toHaveLength(0);
    expect(fx.Db.Rows('MJ: Communication Logs')).toHaveLength(0);
  });

  it('rejects a TemplateID on the classic provider path, which cannot render per recipient', async () => {
    const fx = installFixture();
    seedTemplate([content({ TemplateText: 'Hello {{ FirstName }}' })]);
    await expect(
      fx.Send({ Envelope: undefined, ProviderName: 'Fake', ProviderMessageTypeName: 'Email', Message: { To: '' } as never }),
    ).rejects.toMatchObject({ ParameterName: 'TemplateID' });
    expect(fx.SendProvider.Attempts).toHaveLength(0);
  });
});
