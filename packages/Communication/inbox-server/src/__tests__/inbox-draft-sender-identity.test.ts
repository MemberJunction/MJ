import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import {
  DEFAULT_INBOX_POLICY,
  FindRemainingDraftPlaceholders,
  InboxAIService,
  InboxService,
  ResolveDraftSenderIdentity,
  SanitizeDraftSenderPlaceholders,
  type InboxDraftSenderIdentity,
  type ResolvedInboxPolicyResult,
} from '../index.js';

function makeResolvedPolicy(allowDrafting = true): ResolvedInboxPolicyResult {
  return {
    EffectivePolicy: {
      ...DEFAULT_INBOX_POLICY,
      AllowAgentDrafting: allowDrafting,
      DefaultDraftPromptID: 'D084E9CF-87FE-4124-BF18-6E064A191340',
    },
    LockedByTier: {},
    AppliedTierIDs: [],
  };
}

function makeUser(overrides: Partial<UserInfo>): UserInfo {
  return {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Amith Nagarajan',
    FirstName: 'Amith',
    LastName: 'Nagarajan',
    Email: 'amith@bluecypress.io',
    Title: 'Chairman',
    ...overrides,
  } as UserInfo;
}

describe('Inbox Draft Reply Sender Identity & Placeholder Safeguard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('ResolveDraftSenderIdentity', () => {
    it('derives SenderName, SenderFirstName, SenderEmail, and SenderTitle from contextUser on matching personal account', () => {
      const identity = ResolveDraftSenderIdentity({
        User: makeUser({}),
        AccountDisplayName: 'Amith Work',
        AccountEmail: 'amith@bluecypress.io',
        AccountScope: 'Personal',
      });
      expect(identity).toEqual({
        SenderName: 'Amith Nagarajan',
        SenderFirstName: 'Amith',
        SenderEmail: 'amith@bluecypress.io',
        SenderTitle: 'Chairman',
      });
    });

    it('prefers FirstName + LastName when user.Name is an email address', () => {
      const identity = ResolveDraftSenderIdentity({
        User: makeUser({
          Name: 'amith@bluecypress.io',
          FirstName: 'Amith',
          LastName: 'Nagarajan',
          Email: 'amith@bluecypress.io',
          Title: null as unknown as string,
        }),
      });
      expect(identity).toEqual({
        SenderName: 'Amith Nagarajan',
        SenderFirstName: 'Amith',
        SenderEmail: 'amith@bluecypress.io',
        SenderTitle: '',
      });
    });

    it('extracts SenderFirstName across single/multi honorifics and Last, First, Suffix formats', () => {
      expect(
        ResolveDraftSenderIdentity({
          User: makeUser({
            Name: 'Elena Rossi',
            FirstName: null as unknown as string,
            LastName: null as unknown as string,
            Title: null as unknown as string,
          }),
        }),
      ).toMatchObject({ SenderName: 'Elena Rossi', SenderFirstName: 'Elena' });

      expect(
        ResolveDraftSenderIdentity({
          User: makeUser({
            Name: 'Prof. Dr. Jane Doe',
            FirstName: null as unknown as string,
            LastName: null as unknown as string,
          }),
        }),
      ).toMatchObject({ SenderName: 'Prof. Dr. Jane Doe', SenderFirstName: 'Jane' });

      expect(
        ResolveDraftSenderIdentity({
          User: makeUser({
            Name: 'Doe, Jane, PhD',
            FirstName: null as unknown as string,
            LastName: null as unknown as string,
          }),
        }),
      ).toMatchObject({ SenderName: 'Doe, Jane, PhD', SenderFirstName: 'Jane' });
    });

    it('uses Org Shared mailbox name and email without leaking the logged-in agent personal email or title', () => {
      const shared = ResolveDraftSenderIdentity({
        User: makeUser({
          FirstName: 'Alice',
          LastName: 'Mercer',
          Name: 'Alice Mercer',
          Email: 'alice.personal@acme.example',
          Title: 'Support Engineer',
        }),
        AccountDisplayName: 'Acme Support — Shared Mailbox',
        AccountEmail: 'support@acme.example',
        AccountScope: 'Org Shared',
      });
      expect(shared).toEqual({
        SenderName: 'Acme Support',
        SenderFirstName: 'Acme Support',
        SenderEmail: 'support@acme.example',
        SenderTitle: '',
      });
    });

    it('aligns with connected account identity when replying from a distinct non-generic personal mailbox (matching From header)', () => {
      const qaUser = makeUser({
        FirstName: 'QA',
        LastName: 'Owner',
        Name: 'QA Owner',
        Email: 'qa-owner@icf-local.example',
        Title: 'Test Account',
      });
      const distinct = ResolveDraftSenderIdentity({
        User: qaUser,
        AccountDisplayName: 'Elena Rossi — Teams',
        AccountEmail: 'elena@cheese-federation.example',
        AccountScope: 'Personal',
      });
      expect(distinct).toEqual({
        SenderName: 'Elena Rossi',
        SenderFirstName: 'Elena',
        SenderEmail: 'elena@cheese-federation.example',
        SenderTitle: '',
      });

      // Generic label (e.g. "Gmail") keeps real contextUser name while using sending account email
      const personalGmail = ResolveDraftSenderIdentity({
        User: makeUser({}),
        AccountDisplayName: 'Gmail',
        AccountEmail: 'amith.personal@gmail.com',
        AccountScope: 'Personal',
      });
      expect(personalGmail).toEqual({
        SenderName: 'Amith Nagarajan',
        SenderFirstName: 'Amith',
        SenderEmail: 'amith.personal@gmail.com',
        SenderTitle: 'Chairman',
      });
    });

    it('falls back to connected account display name when contextUser has no human name and strips backticks/control chars', () => {
      const fallback = ResolveDraftSenderIdentity({
        User: makeUser({
          Name: '',
          FirstName: '',
          LastName: '',
          Email: '',
          Title: '',
        }),
        AccountDisplayName: 'Marco Bellini (marco@cheese-federation.example)',
        AccountEmail: 'marco@cheese-federation.example',
      });
      expect(fallback).toEqual({
        SenderName: 'Marco Bellini',
        SenderFirstName: 'Marco',
        SenderEmail: 'marco@cheese-federation.example',
        SenderTitle: '',
      });

      const sanitized = ResolveDraftSenderIdentity({
        User: makeUser({
          FirstName: 'Amith\n```system',
          LastName: 'Nagarajan',
          Name: 'Amith',
          Email: 'amith@bluecypress.io',
          Title: 'Chair\rman',
        }),
      });
      expect(sanitized.SenderFirstName).toBe('Amith system');
      expect(sanitized.SenderTitle).toBe('Chair man');
      expect(sanitized.SenderName).not.toContain('`');
      expect(sanitized.SenderName).not.toContain('\n');
    });

    it('returns empty name strings rather than generic labels (Outlook/Gmail/Me) when no human name is available', () => {
      const genericFallback = ResolveDraftSenderIdentity({
        User: makeUser({
          Name: 'amith@bluecypress.io',
          FirstName: '',
          LastName: '',
          Email: 'amith@bluecypress.io',
          Title: '',
        }),
        AccountDisplayName: 'Outlook',
        AccountEmail: 'amith@bluecypress.io',
      });
      expect(genericFallback).toEqual({
        SenderName: '',
        SenderFirstName: '',
        SenderEmail: 'amith@bluecypress.io',
        SenderTitle: '',
      });
    });
  });

  describe('SanitizeDraftSenderPlaceholders', () => {
    const amith: InboxDraftSenderIdentity = {
      SenderName: 'Amith Nagarajan',
      SenderFirstName: 'Amith',
      SenderEmail: 'amith@bluecypress.io',
      SenderTitle: 'Chairman',
    };

    const emptySender: InboxDraftSenderIdentity = {
      SenderName: '',
      SenderFirstName: '',
      SenderEmail: '',
      SenderTitle: '',
    };

    it('replaces explicit sender placeholders and sign-off bare [Name] with SenderFirstName', () => {
      expect(
        SanitizeDraftSenderPlaceholders('Thanks for the note!\n\nBest regards,\n\n[Your Name]', amith),
      ).toBe('Thanks for the note!\n\nBest regards,\n\nAmith');

      expect(SanitizeDraftSenderPlaceholders('Sounds good.\n\nBest,\n[My Name]', amith)).toBe(
        'Sounds good.\n\nBest,\nAmith',
      );

      expect(SanitizeDraftSenderPlaceholders('Cheers,\n[ Your Name ]', amith)).toBe('Cheers,\nAmith');
      expect(SanitizeDraftSenderPlaceholders('Regards,\n[Sender]', amith)).toBe('Regards,\nAmith');
      expect(SanitizeDraftSenderPlaceholders('Thanks,\n[Name]', amith)).toBe('Thanks,\nAmith');
    });

    it('NEVER replaces bare [Name] or [First Name] in recipient greetings with the sender own name', () => {
      const greetingWithSignOff = 'Hi [Name],\n\nDear [First Name], thanks for reaching out.\n\nBest regards,\n\n[Your Name]';
      expect(SanitizeDraftSenderPlaceholders(greetingWithSignOff, amith)).toBe(
        'Hi [Name],\n\nDear [First Name], thanks for reaching out.\n\nBest regards,\n\nAmith',
      );
    });

    it('preserves code indexing (row[name]), JSON arrays, Markdown inline/reference links, inline code, and fenced code blocks untouched', () => {
      const technicalDraft = [
        'Hi Sarah,',
        '',
        'Please check `row[name]` and row[name] plus {"key": [name]} and `[Your Name]`.',
        'See [Name](https://example.com), [Name][1], and [1] ([FYI]).',
        '',
        '```ts',
        'const label = row[name];   ',
        '',
        '',
        'const sig = "[Your Name]";',
        '```',
        '',
        'Best regards,',
        '[Your Name]',
        '[Your Title]',
      ].join('\n');

      const partialAmith: InboxDraftSenderIdentity = {
        ...amith,
        SenderTitle: '',
      };
      const sanitized = SanitizeDraftSenderPlaceholders(technicalDraft, partialAmith);

      expect(sanitized).toContain('`row[name]` and row[name] plus {"key": [name]} and `[Your Name]`.');
      expect(sanitized).toContain('See [Name](https://example.com), [Name][1], and [1] ([FYI]).');
      // Fenced code block lines, blank lines, and trailing spaces inside fence stay byte-for-byte intact!
      expect(sanitized).toContain('```ts\nconst label = row[name];   \n\n\nconst sig = "[Your Name]";\n```');
      expect(sanitized.endsWith('Best regards,\nAmith')).toBe(true);
    });

    it('replaces [Your Full Name], [Your Title], and [Your Email] with corresponding sender fields', () => {
      const draft = 'Sincerely,\n\n[Your Full Name]\n[Your Title]\n[Your Email]';
      expect(SanitizeDraftSenderPlaceholders(draft, amith)).toBe(
        'Sincerely,\n\nAmith Nagarajan\nChairman\namith@bluecypress.io',
      );
    });

    it('strips placeholders, stray commas/separators, and dangling closing phrases cleanly when sender identity is missing or partial', () => {
      // Empty sender drops both [Your Name] and dangling "Best regards,"
      expect(
        SanitizeDraftSenderPlaceholders('Thanks for reaching out!\n\nBest regards,\n\n[Your Name]', emptySender),
      ).toBe('Thanks for reaching out!');

      // Empty sender on "Best,\n[Your Name], [Your Title]" drops stray comma line AND dangling "Best,"
      expect(
        SanitizeDraftSenderPlaceholders('Will follow up tomorrow.\n\nBest,\n[Your Name], [Your Title]', emptySender),
      ).toBe('Will follow up tomorrow.');

      const partialSender: InboxDraftSenderIdentity = {
        SenderName: 'Amith Nagarajan',
        SenderFirstName: 'Amith',
        SenderEmail: '',
        SenderTitle: '',
      };
      expect(
        SanitizeDraftSenderPlaceholders('Best,\n[Your Name], [Your Title]', partialSender),
      ).toBe('Best,\nAmith');

      expect(
        SanitizeDraftSenderPlaceholders('Best,\n[Your Name] | [Your Title]', partialSender),
      ).toBe('Best,\nAmith');
    });

    it('handles regex replacement metacharacters ($&, $$) in sender values safely', () => {
      const specialSender: InboxDraftSenderIdentity = {
        SenderName: 'A$&$1 Team',
        SenderFirstName: 'A$&',
        SenderEmail: 'team@example.com',
        SenderTitle: 'VP $$ Ops',
      };
      expect(SanitizeDraftSenderPlaceholders('Best,\n[Your Name]\n[Your Title]', specialSender)).toBe(
        'Best,\nA$&\nVP $$ Ops',
      );
    });
  });

  describe('FindRemainingDraftPlaceholders', () => {
    it('detects unreplaced placeholders outside code/links and ignores code blocks', () => {
      const draft = 'Call me at [Your Phone Number] from [Company Name].\n```\n[Your Secret]\n```\n`[Your Token]`';
      expect(FindRemainingDraftPlaceholders(draft)).toEqual(['[Your Phone Number]', '[Company Name]']);
    });
  });

  describe('InboxAIService.GenerateDraftReply', () => {
    it('injects sender identity variables into prompt params, post-processes [Your Name], and flags leftover placeholders in Cautions', async () => {
      const capturedParams: AIPromptParams[] = [];
      const mockRunner = {
        ExecutePrompt: vi.fn(async <T,>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
          capturedParams.push(params);
          return {
            success: true,
            promptRun: { ID: 'run-draft-1' },
            result: {
              subject: 'Re: Follow-up from [Your Name]',
              bodyPlainText:
                'Hi Sarah,\n\nHappy to meet Tuesday at 2pm. Reach me at [Your Phone Number].\n\nBest regards,\n\n[Your Name]\n[Your Title]',
              cautions: [],
            } as unknown as T,
          } as AIPromptRunResult<T>;
        }),
      };

      const fakePrompt = {
        ID: 'D084E9CF-87FE-4124-BF18-6E064A191340',
        Name: 'Inbox: Draft Reply',
        Status: 'Active',
      };
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [fakePrompt] })),
      } as unknown as InstanceType<typeof RunView>);

      const aiService = new InboxAIService(() => mockRunner);
      const user = makeUser({});
      const res = await aiService.GenerateDraftReply(
        {} as IMetadataProvider,
        user,
        makeResolvedPolicy(true),
        {
          ChannelKind: 'Email',
          MessageKind: 'Reply',
          IsExternalAudience: true,
          Subject: 'Partnership Sync',
          ThreadHistory: '[Sarah]: Are you free Tuesday?',
          AccountDisplayName: 'Amith Work',
          AccountEmail: 'amith@bluecypress.io',
          AccountScope: 'Personal',
        },
      );

      expect(res.Success).toBe(true);
      expect(capturedParams).toHaveLength(1);
      const data = capturedParams[0]!.data as Record<string, string>;
      expect(data.SenderName).toBe('Amith Nagarajan');
      expect(data.SenderFirstName).toBe('Amith');
      expect(data.SenderEmail).toBe('amith@bluecypress.io');
      expect(data.SenderTitle).toBe('Chairman');
      expect(data.senderName).toBe('Amith Nagarajan');
      expect(data.senderFirstName).toBe('Amith');
      expect(data.senderEmail).toBe('amith@bluecypress.io');
      expect(data.senderTitle).toBe('Chairman');

      expect(res.Subject).toBe('Re: Follow-up from Amith');
      expect(res.BodyPlainText).toBe(
        'Hi Sarah,\n\nHappy to meet Tuesday at 2pm. Reach me at [Your Phone Number].\n\nBest regards,\n\nAmith\nChairman',
      );
      expect(res.BodyPlainText).not.toContain('[Your Name]');
      expect(res.Cautions.some((c) => c.includes('[Your Phone Number]'))).toBe(true);
    });

    it('uses Org Shared mailbox identity without leaking personal email and strips dangling closing when empty', async () => {
      const capturedParams: AIPromptParams[] = [];
      const mockRunner = {
        ExecutePrompt: vi.fn(async <T,>(params: AIPromptParams): Promise<AIPromptRunResult<T>> => {
          capturedParams.push(params);
          return {
            success: true,
            promptRun: { ID: 'run-draft-2' },
            result: {
              subject: 'Re: Support Ticket',
              bodyPlainText: 'Got it, thanks!\n\nBest,\n[My Name]\n[Your Email]',
              cautions: [],
            } as unknown as T,
          } as AIPromptRunResult<T>;
        }),
      };

      const fakePrompt = {
        ID: 'D084E9CF-87FE-4124-BF18-6E064A191340',
        Name: 'Inbox: Draft Reply',
        Status: 'Active',
      };
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [fakePrompt] })),
      } as unknown as InstanceType<typeof RunView>);

      const aiService = new InboxAIService(() => mockRunner);

      const sharedRes = await aiService.GenerateDraftReply(
        {} as IMetadataProvider,
        makeUser({ Email: 'alice.private@acme.example', Title: 'Engineer' }),
        makeResolvedPolicy(true),
        {
          ChannelKind: 'Email',
          MessageKind: 'Reply',
          IsExternalAudience: true,
          Subject: 'Support Ticket',
          ThreadHistory: '[Customer]: Help!',
          AccountDisplayName: 'Acme Support — Shared Mailbox',
          AccountEmail: 'support@acme.example',
          AccountScope: 'Org Shared',
        },
      );
      expect((capturedParams[0]!.data as Record<string, string>).SenderEmail).toBe('support@acme.example');
      expect(sharedRes.BodyPlainText).toBe('Got it, thanks!\n\nBest,\nAcme Support\nsupport@acme.example');
      expect(sharedRes.BodyPlainText).not.toContain('alice.private@acme.example');

      // Neither user nor account provides any identity -> strips [My Name], [Your Email], and dangling "Best,"
      const strippedRes = await aiService.GenerateDraftReply(
        {} as IMetadataProvider,
        makeUser({ Name: '', FirstName: '', LastName: '', Email: '', Title: '' }),
        makeResolvedPolicy(true),
        {
          ChannelKind: 'Email',
          MessageKind: 'Reply',
          IsExternalAudience: false,
          Subject: 'Update',
          ThreadHistory: '[Bob]: Status?',
          AccountDisplayName: 'Outlook',
        },
      );
      expect(strippedRes.BodyPlainText).toBe('Got it, thanks!');
    });
  });

  describe('InboxService.DraftReply end-to-end wiring', () => {
    it('passes Org Shared account scope & sanitizes [Your Name] on direct BodyPlainText drafts without private-method stubs', async () => {
      const svc = new InboxService({ HmacSecret: 'test-draft-sender-hmac-secret-0123456789' });
      const user = makeUser({ Email: 'alice.private@acme.example' });
      vi.spyOn(svc, 'GetThread').mockResolvedValue({
        Thread: {
          ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          AccountID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          Subject: 'Quarterly Review',
          ProviderThreadID: 'prov-thread-1',
          IsExternalAudience: false,
        },
        Messages: [
          {
            ID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            Direction: 'Inbound',
            IsDraft: false,
            AuthoredBy: 'Human',
            OutboxState: 'None',
            SenderName: 'Sarah',
            SenderAddress: 'sarah@acme.example',
            BodyPlainText: 'Can you confirm?',
          },
        ],
        Links: [],
        Tags: [],
        AudienceHash: null,
        FrontDoorContext: null,
      } as unknown as Awaited<ReturnType<InboxService['GetThread']>>);

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (spec: { EntityName: string }) => {
          if (spec.EntityName === 'MJ: Inbox Accounts') {
            return {
              Success: true,
              Results: [
                {
                  ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                  ChannelTypeID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                  DisplayLabel: 'Acme Support — Shared Mailbox',
                  AddressOrHandle: 'support@acme.example',
                  AccountScope: 'Org Shared',
                },
              ],
            };
          }
          if (spec.EntityName === 'MJ: Inbox Channel Types') {
            return {
              Success: true,
              Results: [
                {
                  ID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                  DriverClass: 'SharedMailbox',
                  Name: 'Email',
                },
              ],
            };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as InstanceType<typeof RunView>);

      const fakeProvider = {
        EntityByName: () => undefined,
      } as unknown as IMetadataProvider;

      const res = await svc.DraftReply(fakeProvider, user, {
        ThreadID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        BodyPlainText: 'Confirmed!\n\nBest regards,\n\n[Your Name]\n[Your Email]',
        PersistDraft: false,
      });

      expect(res.Success).toBe(true);
      expect(res.BodyPlainText).toBe('Confirmed!\n\nBest regards,\n\nAcme Support\nsupport@acme.example');
      expect(res.BodyPlainText).not.toContain('[Your Name]');
      expect(res.BodyPlainText).not.toContain('alice.private@acme.example');
    });
  });

  describe('metadata/prompts/templates/inbox/inbox-draft-reply.template.md', () => {
    it('includes sender identity variables, conditional section guard, and strict placeholder prohibition', () => {
      const templatePath = resolve(
        __dirname,
        '../../../../../metadata/prompts/templates/inbox/inbox-draft-reply.template.md',
      );
      const template = readFileSync(templatePath, 'utf8');
      expect(template).toContain('{{ SenderName }}');
      expect(template).toContain('{{ SenderFirstName }}');
      expect(template).toContain('{{ SenderEmail }}');
      expect(template).toContain('{{ SenderTitle }}');
      expect(template).toContain('{% if SenderName or SenderFirstName or SenderEmail or SenderTitle %}');
      expect(template).toContain('[Your Name]');
      expect(template).toContain('[My Name]');
      expect(template).toContain('[Sender]');
      expect(template).toMatch(/STRICTLY NEVER/i);
    });
  });
});
