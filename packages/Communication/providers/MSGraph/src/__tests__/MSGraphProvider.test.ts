/**
 * Unit tests for the MSGraph provider.
 * Tests: credential resolution, supported operations, email sending, error handling.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoisted: `vi.mock` factories run before normal imports are evaluated, so the shared module has
// to be pulled in during that same phase. The Graph client mock below stays local on purpose —
// it is a flat post/get/patch/delete stub, a different shape from the chain recorder GetEvents
// needs, and the tests here assert against its call args directly.
const shared = await vi.hoisted(async () => await import('./graph-mocks'));

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@memberjunction/communication-types', async () => {
  // Pull the REAL clause combiner from source rather than stubbing it. It is pure and
  // dependency-free for exactly this reason (same rationale as AddressUtils in the Gmail suite):
  // a stub would agree with whatever these tests expect, so the composition that fixes the
  // silent-overwrite bug would never actually be exercised.
  const filterUtils = await vi.importActual<{
    CombineFilterClauses: (clauses: (string | null | undefined)[], operator: string) => string;
  }>('../../../../base-types/src/FilterUtils');
  return {
  ...filterUtils,
  BaseCommunicationProvider: class {
    getSupportedOperations() { return []; }
  },
  resolveCredentialValue: (requestVal: string | undefined, envVal: string | undefined, disableFallback: boolean) => {
    if (requestVal) return requestVal;
    if (!disableFallback && envVal) return envVal;
    return undefined;
  },
  validateRequiredCredentials: (creds: Record<string, unknown>, required: string[], provider: string) => {
    for (const key of required) {
      if (!creds[key]) {
        throw new Error(`${provider}: Missing required credential: ${key}`);
      }
    }
  },
  };
});

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return {
    ...actual,
    RegisterClass: () => (target: unknown) => target,
  };
});

vi.mock('@memberjunction/core', () => ({
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));

vi.mock('env-var', () => shared.envVarMock());

// Mock @azure/identity
// NOTE: the implementation MUST be a regular function, not an arrow - MS Graph's auth
// path constructs `new ClientSecretCredential(...)`, and arrow functions cannot be used
// as constructors ("... is not a constructor").
vi.mock('@azure/identity', () => ({
  ClientSecretCredential: vi.fn().mockImplementation(function () {
    return { getToken: vi.fn().mockResolvedValue({ token: 'test-token' }) };
  }),
  ConfidentialClientApplication: vi.fn(),
}));

// Mock @microsoft/microsoft-graph-client
const { mockGraphApi } = vi.hoisted(() => ({
  mockGraphApi: vi.fn().mockReturnValue({
    post: vi.fn().mockResolvedValue({}),
    get: vi.fn().mockResolvedValue({ value: [] }),
    patch: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@microsoft/microsoft-graph-client', () => ({
  Client: {
    initWithMiddleware: vi.fn().mockReturnValue({
      api: mockGraphApi,
    }),
  },
}));

vi.mock('@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials', () => ({
  // Regular function (not arrow) so `new TokenCredentialAuthenticationProvider(...)` works.
  TokenCredentialAuthenticationProvider: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { MSGraphProvider } from '../MSGraphProvider';
import type { GetMessagesParams } from '@memberjunction/communication-types';
import type { GetMessagesContextDataParams } from '../generic/models';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MSGraphProvider', () => {
  let provider: Record<string, Function>;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new MSGraphProvider() as unknown as Record<string, Function>;
  });

  describe('getSupportedOperations', () => {
    it('should include core messaging operations', () => {
      const ops = provider.getSupportedOperations() as string[];
      expect(ops).toContain('SendSingleMessage');
      expect(ops).toContain('GetMessages');
    });
  });

  describe('GetMessages recipient extraction', () => {
    type NormalizedMessage = {
      To: string;
      ToRecipients: string[];
      CCRecipients: string[];
      ReplyTo: string[];
    };

    /**
     * Drives one Graph message resource through the public GetMessages() path.
     * GetMessages chains .filter().top()[.expand()].get(), so the api mock must be chainable;
     * mockReturnValueOnce keeps the default (non-chainable) api mock intact for other tests.
     */
    const getMessageFor = async (graphMessage: Record<string, unknown>): Promise<NormalizedMessage> => {
      const chain = {
        filter: vi.fn().mockReturnThis(),
        top: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue({ value: [graphMessage] }),
      };
      mockGraphApi.mockReturnValueOnce(chain);

      const result = (await provider.GetMessages({ NumMessages: 1 })) as {
        Success: boolean;
        Messages: NormalizedMessage[];
      };
      expect(result.Success).toBe(true);
      expect(result.Messages).toHaveLength(1);
      return result.Messages[0];
    };

    it('populates ToRecipients and CCRecipients from the Graph recipient collections', async () => {
      const message = await getMessageFor({
        id: 'msg-1',
        conversationId: 'conv-1',
        subject: 'Hello',
        from: { emailAddress: { address: 'assistant@example.com' } },
        replyTo: [{ emailAddress: { address: 'assistant@example.com' } }],
        toRecipients: [
          { emailAddress: { address: 'us@example.org' } },
          { emailAddress: { address: 'other@example.com' } },
        ],
        ccRecipients: [{ emailAddress: { address: 'leader@example.com' } }],
        body: { content: 'body' },
      });
      expect(message.ToRecipients).toEqual(['us@example.org', 'other@example.com']);
      expect(message.CCRecipients).toEqual(['leader@example.com']);
      // Legacy To keeps its historical replyTo[0] behavior — deliberately unchanged.
      expect(message.To).toBe('assistant@example.com');
    });

    it('returns empty arrays when recipient collections are absent and drops address-less entries', async () => {
      const message = await getMessageFor({
        id: 'msg-2',
        conversationId: 'conv-1',
        subject: 'Hello',
        from: { emailAddress: { address: 'assistant@example.com' } },
        toRecipients: [{ emailAddress: {} }],
        body: { content: 'body' },
      });
      expect(message.ToRecipients).toEqual([]);
      expect(message.CCRecipients).toEqual([]);
    });

    it('falls back From from missing/empty from to sender and replyTo for Exchange Online automatic replies', async () => {
      const fromSender = (await getMessageFor({
        id: 'msg-oof-1',
        conversationId: 'conv-oof-1',
        subject: 'Automatic reply: Out of office',
        from: null,
        sender: { emailAddress: { name: 'Jordan Lee', address: 'jordan@partner.org' } },
        body: { content: 'OOO' },
      })) as NormalizedMessage & { From: string };
      expect(fromSender.From).toBe('jordan@partner.org');

      const fromReplyTo = (await getMessageFor({
        id: 'msg-oof-2',
        conversationId: 'conv-oof-2',
        subject: 'Automatic reply: Vacation',
        from: { emailAddress: { address: '' } },
        sender: { emailAddress: {} },
        replyTo: [{ emailAddress: { name: 'Priya Patel', address: 'priya@client.io' } }],
        body: { content: 'OOO' },
      })) as NormalizedMessage & { From: string };
      expect(fromReplyTo.From).toBe('priya@client.io');
    });
  });

  describe('GetMessages narrowing — what actually reaches Graph', () => {
    /** Runs GetMessages and hands back the `$filter` string the Graph client was given. */
    const filterFor = async (params: Record<string, unknown>): Promise<{ filter: string; applied: unknown }> => {
      const chain = {
        filter: vi.fn().mockReturnThis(),
        top: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue({ value: [] }),
      };
      mockGraphApi.mockReturnValueOnce(chain);
      const result = (await provider.GetMessages({ NumMessages: 10, ...params } as never)) as {
        AppliedFilters?: unknown;
      };
      return { filter: chain.filter.mock.calls[0][0] as string, applied: result.AppliedFilters };
    };

    it('asks for everything when the caller narrows nothing', async () => {
      const { filter } = await filterFor({});
      expect(filter).toBe('');
    });

    it('pushes ReceivedAfter down as an inclusive receivedDateTime comparison', async () => {
      const { filter } = await filterFor({ ReceivedAfter: new Date('2026-08-30T12:00:00.000Z') });
      // `ge`, not `gt`: the param is documented as inclusive. Unquoted: quoting the instant makes
      // Graph compare a datetime to a string and reject the request.
      expect(filter).toBe('(receivedDateTime ge 2026-08-30T12:00:00.000Z)');
    });

    it('pushes ReceivedBefore down as an inclusive upper bound', async () => {
      const { filter } = await filterFor({ ReceivedBefore: new Date('2026-08-31T00:00:00.000Z') });
      expect(filter).toBe('(receivedDateTime le 2026-08-31T00:00:00.000Z)');
    });

    it('combines both bounds into a single range', async () => {
      const { filter } = await filterFor({
        ReceivedAfter: new Date('2026-08-30T00:00:00.000Z'),
        ReceivedBefore: new Date('2026-08-31T00:00:00.000Z'),
      });
      expect(filter).toBe(
        '(receivedDateTime ge 2026-08-30T00:00:00.000Z) and (receivedDateTime le 2026-08-31T00:00:00.000Z)',
      );
    });

    it('converts a non-UTC Date to UTC rather than sending local time', async () => {
      // A caller can hand over any Date. Graph has no idea what timezone the caller sits in, so an
      // unconverted local instant would silently shift the boundary by the UTC offset.
      const { filter } = await filterFor({ ReceivedAfter: new Date(Date.UTC(2026, 7, 30, 5, 30, 0)) });
      expect(filter).toBe('(receivedDateTime ge 2026-08-30T05:30:00.000Z)');
    });

    describe('a caller-supplied ContextData.Filter NARROWS, it does not replace', () => {
      /**
       * THE REGRESSION THIS FILE EXISTS FOR. The old code assigned `filter = ContextData.Filter`
       * unconditionally, so asking for unread mail AND a custom clause returned READ mail — the
       * caller's first constraint vanished with nothing reported. Both must survive.
       */
      it('keeps UnreadOnly when a custom filter is also supplied', async () => {
        const { filter } = await filterFor({ UnreadOnly: true, ContextData: { Filter: "(from/emailAddress/address eq 'a@b.com')" } });
        expect(filter).toContain('(isRead eq false)');
        expect(filter).toContain("(from/emailAddress/address eq 'a@b.com')");
        expect(filter).toBe("(isRead eq false) and (from/emailAddress/address eq 'a@b.com')");
      });

      it('keeps the date bounds too', async () => {
        const { filter } = await filterFor({
          ReceivedAfter: new Date('2026-08-30T00:00:00.000Z'),
          ContextData: { Filter: '(hasAttachments eq true)' },
        });
        expect(filter).toBe('(receivedDateTime ge 2026-08-30T00:00:00.000Z) and (hasAttachments eq true)');
      });
    });

    it('reports exactly which narrowings it applied', async () => {
      const { applied } = await filterFor({ ReceivedAfter: new Date('2026-08-30T00:00:00.000Z'), UnreadOnly: true });
      expect(applied).toEqual({
        ReceivedAfter: true,
        ReceivedBefore: false,
        UnreadOnly: true,
        IncludeFolders: false,
        ExcludeFolders: false,
      });
    });

    it('reports false for narrowings the caller never asked for', async () => {
      // AppliedFilters answers "is this result set narrowed", not "what was requested" — a caller
      // deciding whether to filter again needs the former.
      const { applied } = await filterFor({});
      expect(applied).toEqual({
        ReceivedAfter: false,
        ReceivedBefore: false,
        UnreadOnly: false,
        IncludeFolders: false,
        ExcludeFolders: false,
      });
    });

    it('declares all retrieval capabilities, because Graph filters date, unread, and folder server-side', async () => {
      expect(provider.MessageRetrieval).toEqual({
        FilterByReceivedDate: true,
        FilterByUnread: true,
        FilterByFolder: true,
      });
    });

    describe('folder filtering (IncludeFolders / ExcludeFolders)', () => {
      interface RecordedMessagesCall {
        path: string;
        filter: string;
        top: number;
      }

      const setupMailboxFolders = (
        messagesToReturn: Array<Record<string, unknown>> = [],
      ): { calls: RecordedMessagesCall[]; rawPaths: string[] } => {
        const calls: RecordedMessagesCall[] = [];
        const rawPaths: string[] = [];

        mockGraphApi.mockImplementation((apiPath: string) => {
          rawPaths.push(apiPath);

          // Top-level mailFolders
          if (apiPath.includes('/mailFolders?$top=')) {
            return {
              get: vi.fn().mockResolvedValue({
                value: [
                  { id: 'folder-inbox', displayName: 'Inbox', childFolderCount: 1 },
                  { id: 'folder-sent', displayName: 'Sent Items', childFolderCount: 0 },
                  { id: 'folder-deleted', displayName: 'Deleted Items', childFolderCount: 0 },
                  { id: 'folder-junk', displayName: 'Junk Email', childFolderCount: 0 },
                  { id: 'folder-vip', displayName: 'VIP', childFolderCount: 0 },
                ],
              }),
            };
          }

          // Child folders under Inbox
          if (apiPath.includes('/mailFolders/folder-inbox/childFolders')) {
            return {
              get: vi.fn().mockResolvedValue({
                value: [
                  { id: 'folder-github', displayName: 'GitHub', parentFolderId: 'folder-inbox', childFolderCount: 0 },
                ],
              }),
            };
          }

          // Messages call (either /messages or /mailFolders/{id}/messages)
          if (apiPath.endsWith('/messages')) {
            let recordedFilter = '';
            let recordedTop = 0;
            const chain = {
              filter: vi.fn((f: string) => {
                recordedFilter = f;
                return chain;
              }),
              top: vi.fn((t: number) => {
                recordedTop = t;
                return chain;
              }),
              expand: vi.fn().mockReturnThis(),
              get: vi.fn(async () => {
                calls.push({ path: apiPath, filter: recordedFilter, top: recordedTop });
                return { value: messagesToReturn };
              }),
            };
            return chain;
          }

          // Unknown direct folder lookup -> 404
          return {
            get: vi.fn().mockRejectedValue({ statusCode: 404, message: 'ErrorItemNotFound' }),
          };
        });

        return { calls, rawPaths };
      };

      it('routes a single IncludeFolders ("Inbox") directly to /mailFolders/{id}/messages and populates FolderID/FolderName', async () => {
        const { calls } = setupMailboxFolders([
          {
            id: 'msg-1',
            conversationId: 'conv-1',
            parentFolderId: 'folder-inbox',
            subject: 'Direct Inbox Email',
            from: { emailAddress: { address: 'boss@example.com' } },
            sender: { emailAddress: { address: 'boss@example.com' } },
            body: { content: 'Hello' },
          },
        ]);

        const result = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 10,
          IncludeFolders: ['Inbox'],
        });

        expect(result.Success).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].path).toContain('/mailFolders/folder-inbox/messages');
        expect(calls[0].filter).toBe('');
        expect(result.AppliedFilters).toEqual({
          ReceivedAfter: false,
          ReceivedBefore: false,
          UnreadOnly: false,
          IncludeFolders: true,
          ExcludeFolders: false,
        });
        expect(result.Messages).toHaveLength(1);
        expect(result.Messages[0].FolderID).toBe('folder-inbox');
        expect(result.Messages[0].FolderName).toBe('Inbox');
      });

      it('resolves nested child folders by both bare display name ("GitHub") and path syntax ("Inbox/GitHub")', async () => {
        const { calls } = setupMailboxFolders([
          {
            id: 'msg-gh',
            parentFolderId: 'folder-github',
            subject: 'PR #42',
            from: { emailAddress: { address: 'notifications@github.com' } },
            body: { content: 'Review requested' },
          },
        ]);

        const byBareName = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 5,
          IncludeFolders: ['GitHub'],
        });
        expect(byBareName.Success).toBe(true);
        expect(calls[0].path).toContain('/mailFolders/folder-github/messages');
        expect(byBareName.Messages[0].FolderID).toBe('folder-github');
        expect(byBareName.Messages[0].FolderName).toBe('GitHub');

        const byPath = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 5,
          IncludeFolders: ['Inbox/GitHub'],
        });
        expect(byPath.Success).toBe(true);
        expect(calls[1].path).toContain('/mailFolders/folder-github/messages');

        // Handles repeated slashes and backslashes cleanly without regex backtracking
        const bySlashes = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 5,
          IncludeFolders: ['///Inbox\\\\GitHub///'],
        });
        expect(bySlashes.Success).toBe(true);
        expect(calls[2].path).toContain('/mailFolders/folder-github/messages');
      });

      it('composes parentFolderId eq OR clause for multiple IncludeFolders', async () => {
        const { calls } = setupMailboxFolders([]);

        const result = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 10,
          IncludeFolders: ['Inbox', 'VIP'],
        });

        expect(result.Success).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].path).toMatch(/\/users\/[^/]+\/messages$/);
        expect(calls[0].filter).toBe("(parentFolderId eq 'folder-inbox' or parentFolderId eq 'folder-vip')");
        expect(result.AppliedFilters?.IncludeFolders).toBe(true);
      });

      it('composes parentFolderId ne clauses for ExcludeFolders alongside UnreadOnly', async () => {
        const { calls } = setupMailboxFolders([]);

        const result = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 15,
          UnreadOnly: true,
          ExcludeFolders: ['GitHub', 'Deleted Items', 'Junk Email'],
        });

        expect(result.Success).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].path).toMatch(/\/users\/[^/]+\/messages$/);
        expect(calls[0].filter).toBe(
          "(isRead eq false) and (parentFolderId ne 'folder-github') and (parentFolderId ne 'folder-deleted') and (parentFolderId ne 'folder-junk')",
        );
        expect(result.AppliedFilters).toEqual({
          ReceivedAfter: false,
          ReceivedBefore: false,
          UnreadOnly: true,
          IncludeFolders: false,
          ExcludeFolders: true,
        });
      });

      it('combines IncludeFolders + ExcludeFolders + UnreadOnly cleanly and short-circuits when all includes are excluded', async () => {
        const { calls } = setupMailboxFolders([]);

        // Include Inbox + GitHub, exclude GitHub -> collapses to single-folder /mailFolders/folder-inbox/messages + UnreadOnly
        const narrowed = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 10,
          UnreadOnly: true,
          IncludeFolders: ['Inbox', 'GitHub'],
          ExcludeFolders: ['GitHub'],
        });
        expect(narrowed.Success).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].path).toContain('/mailFolders/folder-inbox/messages');
        expect(calls[0].filter).toBe('(isRead eq false)');
        expect(narrowed.AppliedFilters).toEqual({
          ReceivedAfter: false,
          ReceivedBefore: false,
          UnreadOnly: true,
          IncludeFolders: true,
          ExcludeFolders: true,
        });

        // Include Inbox, exclude Inbox -> short-circuits with empty messages and no /messages call
        const empty = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 10,
          IncludeFolders: ['Inbox'],
          ExcludeFolders: ['Inbox'],
        });
        expect(empty.Success).toBe(true);
        expect(empty.Messages).toEqual([]);
        expect(empty.AppliedFilters?.IncludeFolders).toBe(true);
        expect(empty.AppliedFilters?.ExcludeFolders).toBe(true);
        expect(calls).toHaveLength(1); // no second /messages call made
      });

      it('does NOT leak unfiltered mailbox when IncludeFolders cannot be resolved', async () => {
        const { calls } = setupMailboxFolders([]);

        const result = await provider.GetMessages({
          Identifier: 'user@example.com',
          NumMessages: 10,
          IncludeFolders: ['NonExistentFolder'],
        });

        expect(result.Success).toBe(false);
        expect(result.Messages).toEqual([]);
        expect(result.ErrorMessage).toContain('NonExistentFolder');
        expect(result.AppliedFilters?.IncludeFolders).toBe(false);
        expect(calls).toHaveLength(0);
      });
    });

    describe('ContextData.Expand is sent as $expand', () => {
      const EXPAND = "singleValueExtendedProperties($filter=id eq 'String 0x1042' or id eq 'Integer 0x0036')";
      const PROPS = [{ id: 'String 0x1042', value: '<a@x>' }];

      /**
       * Like Graph, this chain returns the extended properties ONLY when `$expand` asked for them, so
       * the SourceData assertion below fails if the provider stops sending it.
       */
      const run = async (params: GetMessagesParams<GetMessagesContextDataParams>) => {
        let expanded: string | undefined;
        const chain = {
          filter: vi.fn().mockReturnThis(),
          top: vi.fn().mockReturnThis(),
          expand: vi.fn((e: string) => {
            expanded = e;
            return chain;
          }),
          get: vi.fn(async () => ({ value: [{ id: 'm1', subject: 'Quote', ...(expanded ? { singleValueExtendedProperties: PROPS } : {}) }] })),
        };
        mockGraphApi.mockReturnValueOnce(chain);
        const result = await provider.GetMessages(params);
        return { chain, result };
      };

      it('sends it, and the extended properties come back in SourceData', async () => {
        const { chain, result } = await run({ Identifier: 'rep@example.com', NumMessages: 10, ContextData: { Expand: EXPAND } });
        expect(chain.expand).toHaveBeenCalledWith(EXPAND);
        expect(result.SourceData?.[0]).toMatchObject({ singleValueExtendedProperties: PROPS });
      });

      it('sends no $expand when none is asked for, or a blank one', async () => {
        const absent = await run({ Identifier: 'rep@example.com', NumMessages: 10 });
        const blank = await run({ Identifier: 'rep@example.com', NumMessages: 10, ContextData: { Expand: '   ' } });
        expect(absent.chain.expand).not.toHaveBeenCalled();
        expect(blank.chain.expand).not.toHaveBeenCalled();
        expect(absent.result.SourceData?.[0]).not.toHaveProperty('singleValueExtendedProperties');
      });

      it('keeps the composed filter and $top alongside it', async () => {
        const { chain } = await run({
          Identifier: 'rep@example.com',
          NumMessages: 5,
          ReceivedAfter: new Date('2026-11-01T00:00:00.000Z'),
          ContextData: { Filter: "categories/any(c:c eq 'Platform')", Expand: EXPAND },
        });
        expect(chain.filter).toHaveBeenCalledWith("(receivedDateTime ge 2026-11-01T00:00:00.000Z) and categories/any(c:c eq 'Platform')");
        expect(chain.top).toHaveBeenCalledWith(5);
        expect(chain.expand).toHaveBeenCalledWith(EXPAND);
      });
    });
  });

  describe('credential resolution', () => {
    it('should return failure when required credentials are missing with fallback disabled', async () => {
      const message = {
        From: 'sender@example.com',
        To: 'recipient@example.com',
        ProcessedSubject: 'Test',
        ProcessedBody: 'Body',
        ProcessedHTMLBody: '',
        CCRecipients: [],
        BCCRecipients: [],
        ContextData: {},
      };

      const result = await provider.SendSingleMessage(message, { disableEnvironmentFallback: true }) as Record<string, unknown>;
      expect(result.Success).toBe(false);
    });

    /**
     * THE DEFECT THIS BLOCK EXISTS FOR. The `Azure Service Principal` credential type declares three
     * fields and requires all three. `resolveCredentials` used to validate FOUR, demanding an
     * `accountEmail` the type has no way to carry, so a credential stored through the Credentials
     * engine could not drive a single operation — it failed before doing any work. It went unnoticed
     * only because the AZURE_ACCOUNT_EMAIL environment fallback covered for it.
     */
    /** GetMessages chains .filter().top().get(); the default api mock is deliberately not chainable. */
    const expectChainedCall = () => {
      const chain = {
        filter: vi.fn().mockReturnThis(),
        top: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue({ value: [] }),
      };
      mockGraphApi.mockReturnValueOnce(chain);
    };

    const PRINCIPAL = {
      tenantId: '00000000-0000-0000-0000-000000000001',
      clientId: '00000000-0000-0000-0000-000000000002',
      clientSecret: 'secret',
      disableEnvironmentFallback: true,
    };

    /**
     * Reply used to pass NO request-level candidate, so it could only resolve `creds.accountEmail` —
     * a property the `Azure Service Principal` type declares nowhere, and whose environment source
     * `disableEnvironmentFallback` removes. It was therefore unreachable on precisely the stored
     * credential the mailbox rework exists to support, and no test saw it: the suite only covered
     * operations that already named their own mailbox.
     */
    it('resolves the Reply mailbox from ContextData, not only from the credential', async () => {
      const chain = { post: vi.fn().mockResolvedValue({}) };
      mockGraphApi.mockReturnValueOnce(chain);

      const result = await provider.ReplyToMessage({
        MessageID: 'msg-1',
        Message: { ProcessedBody: 'body', ProcessedHTMLBody: '' },
        ContextData: { Email: 'named@example.com' },
      }, PRINCIPAL) as Record<string, unknown>;

      expect(result.Success).toBe(true);
      expect(String(mockGraphApi.mock.calls.at(-1)?.[0])).toContain(encodeURIComponent('named@example.com'));
    });

    /**
     * And still refuses, by name, when neither the request nor the credential carries one.
     *
     * Reply RETURNS that refusal rather than throwing, because unlike `GetMessages` it has a
     * try/catch — and the catch carries the exception message, so the operation and both ways to
     * supply a mailbox reach the caller instead of being flattened to "Error sending message".
     */
    it('refuses Reply when no mailbox resolves anywhere, and says why', async () => {
      const result = await provider.ReplyToMessage({
        MessageID: 'msg-1',
        Message: { ProcessedBody: 'body', ProcessedHTMLBody: '' },
      }, PRINCIPAL) as Record<string, unknown>;

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('ReplyToMessage');
      expect(result.ErrorMessage).toContain('needs a mailbox');
    });

    it('accepts a three-field service principal when the operation names its own mailbox', async () => {
      expectChainedCall();
      const result = await provider.GetMessages({
        Identifier: 'named@example.com',
        NumMessages: 5,
      }, PRINCIPAL) as Record<string, unknown>;

      expect(result.Success).toBe(true);
    });

    /**
     * A mailbox is still required — it is just demanded where it is needed rather than up front.
     *
     * It REJECTS rather than returning a failure result because `GetMessages` has no try/catch: a
     * credential problem has always propagated as an exception from this method, since
     * `resolveCredentials` throws too. Pinning the existing contract rather than quietly changing it.
     */
    it('refuses, naming the operation and the way out, when no mailbox resolves anywhere', async () => {
      await expect(provider.GetMessages({ NumMessages: 5 }, PRINCIPAL)).rejects.toThrow(
        /GetMessages needs a mailbox.*accountEmail/s
      );
    });

    /**
     * The failure must never be a mailbox literally named "undefined". This package does not enable
     * strictNullChecks, so nothing but the guard stands between a missing mailbox and a Graph 404
     * that reads like "message not found" — a wrong answer wearing the costume of a real one.
     */
    it('refuses before calling Graph at all, rather than requesting mailbox "undefined"', async () => {
      const before = mockGraphApi.mock.calls.length;
      await expect(provider.GetMessages({ NumMessages: 5 }, PRINCIPAL)).rejects.toThrow(/needs a mailbox/);

      expect(mockGraphApi.mock.calls.length).toBe(before);
      for (const call of mockGraphApi.mock.calls) {
        expect(String(call[0])).not.toContain('undefined');
      }
    });

    it('still uses accountEmail as the default when the request names no mailbox', async () => {
      expectChainedCall();
      const result = await provider.GetMessages({ NumMessages: 5 }, {
        ...PRINCIPAL,
        accountEmail: 'default@example.com',
      }) as Record<string, unknown>;

      expect(result.Success).toBe(true);
      expect(String(mockGraphApi.mock.calls.at(-1)?.[0])).toContain(encodeURIComponent('default@example.com'));
    });

    it('lets the request outrank that default', async () => {
      expectChainedCall();
      await provider.GetMessages({ Identifier: 'named@example.com', NumMessages: 5 }, {
        ...PRINCIPAL,
        accountEmail: 'default@example.com',
      });

      const path = String(mockGraphApi.mock.calls.at(-1)?.[0]);
      expect(path).toContain(encodeURIComponent('named@example.com'));
      expect(path).not.toContain(encodeURIComponent('default@example.com'));
    });
  });

  describe('CreateDraft', () => {
    it('should be a function on the provider', () => {
      expect(typeof provider.CreateDraft).toBe('function');
    });
  });

  // -------------------------------------------------------------------------
  // Push-notification subscriptions
  // -------------------------------------------------------------------------

  // Builds a Graph client chain object and wires the hoisted api() mock to return it,
  // so tests can inspect the post/patch/delete payloads and stub responses.
  const wireChain = (overrides: Record<string, ReturnType<typeof vi.fn>> = {}) => {
    const chain = {
      post: vi.fn().mockResolvedValue({}),
      get: vi.fn().mockResolvedValue({ value: [] }),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(undefined),
      filter: vi.fn(),
      ...overrides,
    };
    // filter() is chainable (returns the same object) for findSystemFolder's search path.
    chain.filter.mockReturnValue(chain);
    mockGraphApi.mockReturnValue(chain);
    return chain;
  };

  describe('getSupportedOperations (subscriptions)', () => {
    it('includes the four subscription operations', () => {
      const ops = provider.getSupportedOperations() as string[];
      expect(ops).toContain('CreateSubscription');
      expect(ops).toContain('RenewSubscription');
      expect(ops).toContain('DeleteSubscription');
      expect(ops).toContain('ParseNotification');
    });

    it('capability invariant: capabilities defined IFF ops present', () => {
      const caps = provider.GetSubscriptionCapabilities();
      const ops = provider.getSupportedOperations() as string[];
      const subOps = ['CreateSubscription', 'RenewSubscription', 'DeleteSubscription', 'ParseNotification'];
      const allPresent = subOps.every((op) => ops.includes(op));
      expect(caps !== undefined).toBe(allPresent);
    });
  });

  describe('GetSubscriptionCapabilities', () => {
    it('matches the Graph mail spec', () => {
      const caps = provider.GetSubscriptionCapabilities();
      expect(caps).toEqual({
        MaxLifetimeMinutes: 4230,
        SupportedChangeTypes: ['created', 'updated', 'deleted'],
        RequiresEndpointValidation: true,
        SupportsSubscriptionManagement: true,
        DeliversPayloadInline: false,
      });
    });
  });

  describe('CreateSubscription', () => {
    const baseParams = () => ({
      ChangeTypes: ['created'],
      NotificationUrl: 'https://api.example.com/hook',
      ClientState: 'secret-123',
      Identifier: 'support@customer.org',
    });

    it('posts to AZURE_GRAPH_ENDPOINT root /v1.0/subscriptions with default inbox and no extra calls', async () => {
      const chain = wireChain({ post: vi.fn().mockResolvedValue({ id: 'sub-1', expirationDateTime: '2026-07-25T00:00:00Z' }) });
      const result = await provider.CreateSubscription(baseParams());

      expect(result.Success).toBe(true);
      expect(result.SubscriptionID).toBe('sub-1');
      expect(result.ExpiresAt).toEqual(new Date('2026-07-25T00:00:00Z'));

      // URL is the Graph root, not users-rooted, not bare relative.
      expect(mockGraphApi).toHaveBeenCalledWith('https://graph.microsoft.com/v1.0/subscriptions');
      // No folder-resolution call for well-known 'inbox'.
      expect(chain.get).not.toHaveBeenCalled();

      const body = chain.post.mock.calls[0][0];
      expect(body.changeType).toBe('created');
      expect(body.notificationUrl).toBe('https://api.example.com/hook');
      expect(body.clientState).toBe('secret-123');
      expect(body.resource).toBe("/users/support@customer.org/mailFolders('inbox')/messages");
      expect(typeof body.expirationDateTime).toBe('string');
    });

    it('falls back to creds.accountEmail when Identifier is empty', async () => {
      const chain = wireChain({ post: vi.fn().mockResolvedValue({ id: 'sub-fb' }) });
      await provider.CreateSubscription({ ...baseParams(), Identifier: '' });
      // Empty string must NOT produce /users//... - falls back to the env account email.
      expect(chain.post.mock.calls[0][0].resource).toBe("/users/test@example.com/mailFolders('inbox')/messages");
    });

    it('passes a well-known folder name (sent) through with no resolution call', async () => {
      const chain = wireChain({ post: vi.fn().mockResolvedValue({ id: 'sub-2' }) });
      await provider.CreateSubscription({ ...baseParams(), ContextData: { folderName: 'sent' } });
      expect(chain.get).not.toHaveBeenCalled();
      expect(chain.post.mock.calls[0][0].resource).toBe("/users/support@customer.org/mailFolders('sentitems')/messages");
    });

    it('uses ContextData.folderId verbatim as an escape hatch (no resolution call)', async () => {
      const chain = wireChain({ post: vi.fn().mockResolvedValue({ id: 'sub-3' }) });
      await provider.CreateSubscription({ ...baseParams(), ContextData: { folderId: 'AAMkCustomId' } });
      expect(chain.get).not.toHaveBeenCalled();
      expect(chain.post.mock.calls[0][0].resource).toBe("/users/support@customer.org/mailFolders('AAMkCustomId')/messages");
    });

    it('resolves a custom display-name folder to an ID via findSystemFolder', async () => {
      const chain = wireChain({
        get: vi.fn().mockResolvedValue({ id: 'AAMkResolved' }),
        post: vi.fn().mockResolvedValue({ id: 'sub-4' }),
      });
      await provider.CreateSubscription({ ...baseParams(), ContextData: { folderName: 'Support Cases' } });
      expect(chain.get).toHaveBeenCalled();
      expect(chain.post.mock.calls[0][0].resource).toBe("/users/support@customer.org/mailFolders('AAMkResolved')/messages");
    });

    it('fails when a custom folder cannot be resolved', async () => {
      wireChain({
        get: vi.fn().mockResolvedValue({ value: [] }), // no id, no search match
        post: vi.fn().mockResolvedValue({ id: 'should-not-happen' }),
      });
      const result = await provider.CreateSubscription({ ...baseParams(), ContextData: { folderName: 'Nonexistent' } });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Could not resolve folder');
    });

    it('clamps expiration to 4230 minutes when requested too far out', async () => {
      const chain = wireChain({ post: vi.fn().mockResolvedValue({ id: 'sub-5' }) });
      const farFuture = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days
      await provider.CreateSubscription({ ...baseParams(), RequestedExpiration: farFuture });
      const sent = new Date(chain.post.mock.calls[0][0].expirationDateTime).getTime();
      const maxAllowed = Date.now() + 4230 * 60 * 1000;
      expect(sent).toBeLessThanOrEqual(maxAllowed + 1000);
      expect(sent).toBeLessThan(farFuture.getTime());
    });

    it('fail-fast: rejects empty ClientState without touching Graph', async () => {
      const chain = wireChain();
      const result = await provider.CreateSubscription({ ...baseParams(), ClientState: '' });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('ClientState');
      expect(chain.post).not.toHaveBeenCalled();
    });

    it('fail-fast: rejects ClientState over 128 chars without touching Graph', async () => {
      const chain = wireChain();
      const result = await provider.CreateSubscription({ ...baseParams(), ClientState: 'x'.repeat(129) });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('128');
      expect(chain.post).not.toHaveBeenCalled();
    });

    it('fail-fast: rejects non-https NotificationUrl without touching Graph', async () => {
      const chain = wireChain();
      const result = await provider.CreateSubscription({ ...baseParams(), NotificationUrl: 'http://insecure.example.com/hook' });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('https');
      expect(chain.post).not.toHaveBeenCalled();
    });

    it('surfaces a Graph error in ErrorMessage', async () => {
      wireChain({ post: vi.fn().mockRejectedValue(new Error('Endpoint validation failed')) });
      const result = await provider.CreateSubscription(baseParams());
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Endpoint validation failed');
    });
  });

  describe('RenewSubscription', () => {
    it('PATCHes a clamped expiration and returns the new expiration', async () => {
      const chain = wireChain({ patch: vi.fn().mockResolvedValue({ id: 'sub-1', expirationDateTime: '2026-07-25T00:00:00Z' }) });
      const result = await provider.RenewSubscription({ SubscriptionID: 'sub-1' });
      expect(result.Success).toBe(true);
      expect(result.ExpiresAt).toEqual(new Date('2026-07-25T00:00:00Z'));
      expect(mockGraphApi).toHaveBeenCalledWith('https://graph.microsoft.com/v1.0/subscriptions/sub-1');
      expect(typeof chain.patch.mock.calls[0][0].expirationDateTime).toBe('string');
    });

    it('returns a debuggable failure on 404 (expired or wrong credentials)', async () => {
      wireChain({ patch: vi.fn().mockRejectedValue({ statusCode: 404 }) });
      const result = await provider.RenewSubscription({ SubscriptionID: 'gone' });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('expired or created under different credentials');
    });
  });

  describe('DeleteSubscription', () => {
    it('DELETEs and returns success', async () => {
      const chain = wireChain();
      const result = await provider.DeleteSubscription({ SubscriptionID: 'sub-1' });
      expect(result.Success).toBe(true);
      expect(chain.delete).toHaveBeenCalled();
      expect(mockGraphApi).toHaveBeenCalledWith('https://graph.microsoft.com/v1.0/subscriptions/sub-1');
    });

    it('treats a 404 as success (idempotent delete)', async () => {
      wireChain({ delete: vi.fn().mockRejectedValue({ statusCode: 404 }) });
      const result = await provider.DeleteSubscription({ SubscriptionID: 'already-gone' });
      expect(result.Success).toBe(true);
    });
  });

  describe('ParseNotification', () => {
    it('returns a handshake for a validationToken (no decoding)', async () => {
      const result = await provider.ParseNotification({
        Headers: {},
        QueryParams: { validationToken: 'abc%2B123' },
        RawBody: '',
      });
      expect(result.Success).toBe(true);
      expect(result.Handshake).toEqual({
        ResponseStatus: 200,
        ResponseBody: 'abc%2B123', // verbatim - not decoded
        ResponseContentType: 'text/plain',
      });
      expect(result.Notifications).toEqual([]);
      expect(result.SuggestedResponseStatus).toBe(200);
    });

    it('normalizes a well-formed message notification', async () => {
      const body = JSON.stringify({
        value: [{
          subscriptionId: 'sub-1',
          clientState: 'secret-123',
          changeType: 'created',
          resource: "Users/support@customer.org/Messages/AAMkMsgId",
          resourceData: { id: 'AAMkMsgId' },
        }],
      });
      const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: body });
      expect(result.Success).toBe(true);
      expect(result.SuggestedResponseStatus).toBe(202);
      expect(result.SignatureValid).toBeUndefined();
      expect(result.Notifications).toHaveLength(1);
      const n = result.Notifications[0];
      expect(n.Kind).toBe('message');
      expect(n.SubscriptionID).toBe('sub-1');
      expect(n.ClientState).toBe('secret-123');
      expect(n.ChangeType).toBe('created');
      expect(n.MessageIDs).toEqual(['AAMkMsgId']);
      expect(n.Identifier).toBe('support@customer.org');
    });

    it('parses the Identifier from the mailFolders-shaped resource, case-insensitively', async () => {
      const body = JSON.stringify({
        value: [{
          subscriptionId: 'sub-2',
          resource: "users/abc-123-guid/mailFolders('inbox')/messages/AAMk",
          resourceData: { id: 'AAMk' },
        }],
      });
      const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: body });
      expect(result.Notifications[0].Identifier).toBe('abc-123-guid');
    });

    it('maps lifecycle events to Kind=lifecycle', async () => {
      const body = JSON.stringify({
        value: [{ subscriptionId: 'sub-1', lifecycleEvent: 'reauthorizationRequired' }],
      });
      const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: body });
      expect(result.Notifications[0].Kind).toBe('lifecycle');
      expect(result.Notifications[0].LifecycleEvent).toBe('reauthorizationRequired');
      expect(result.Notifications[0].MessageIDs).toEqual([]);
    });

    it('produces one NormalizedNotification per value[] item', async () => {
      const body = JSON.stringify({
        value: [
          { subscriptionId: 's1', changeType: 'created', resourceData: { id: 'm1' } },
          { subscriptionId: 's2', changeType: 'updated', resourceData: { id: 'm2' } },
        ],
      });
      const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: body });
      expect(result.Notifications).toHaveLength(2);
      expect(result.Notifications.map((n: { MessageIDs: string[] }) => n.MessageIDs[0])).toEqual(['m1', 'm2']);
    });

    it('returns failure (400) on malformed JSON, never throwing', async () => {
      const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: '{not json' });
      expect(result.Success).toBe(false);
      expect(result.SuggestedResponseStatus).toBe(400);
      expect(result.Notifications).toEqual([]);
    });

    it('returns failure (400) when value[] is missing', async () => {
      const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: '{"foo":"bar"}' });
      expect(result.Success).toBe(false);
      expect(result.SuggestedResponseStatus).toBe(400);
    });

    it('never throws on hostile/garbage input (fuzz-ish)', async () => {
      const garbage = ['', '[]', 'null', 'true', '"a string"', '{"value":null}', '{"value":42}', ' ', '{"value":[null,42,"x"]}'];
      for (const raw of garbage) {
        const result = await provider.ParseNotification({ Headers: {}, QueryParams: {}, RawBody: raw });
        expect(typeof result.Success).toBe('boolean');
        expect(Array.isArray(result.Notifications)).toBe(true);
      }
    });
  });
});

describe('MSGraphProvider — forward mailbox, direction and Bcc (#4322 #5811)', () => {
  let provider: Record<string, Function>;
  const MAILBOX = 'test@example.com'; // AZURE_ACCOUNT_EMAIL in the shared env mock

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new MSGraphProvider() as unknown as Record<string, Function>;
  });

  type Mapped = { Direction?: string; BCCRecipients?: string[] };

  /** Routes each Graph path: the message list, or the Sent Items folder lookup. */
  const getMessagesFor = async (graphMessages: Record<string, unknown>[], sentItemsId = 'sent-folder-id'): Promise<{ messages: Mapped[]; paths: string[] }> => {
    const paths: string[] = [];
    mockGraphApi.mockImplementation((path: string) => {
      paths.push(path);
      const isFolder = path.endsWith('/mailFolders/sentitems');
      const chain = {
        filter: vi.fn().mockReturnThis(),
        top: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue(isFolder ? { id: sentItemsId } : { value: graphMessages }),
      };
      return chain;
    });
    const result = (await provider.GetMessages({ NumMessages: 10 })) as { Messages: Mapped[] };
    return { messages: result.Messages, paths };
  };

  const msg = (overrides: Record<string, unknown>) => ({
    id: 'm', conversationId: 'c', subject: 's', body: { content: 'b' }, parentFolderId: 'inbox-id', ...overrides,
  });

  it('maps a message sent on someone\'s behalf (from = executive, sender = this mailbox) as Outbound', async () => {
    const { messages } = await getMessagesFor([msg({
      from: { emailAddress: { address: 'executive@example.com' } },
      sender: { emailAddress: { address: MAILBOX } },
    })]);
    expect(messages[0].Direction).toBe('Outbound');
  });

  it('maps a message in Sent Items as Outbound and an ordinary received one as Inbound', async () => {
    const { messages } = await getMessagesFor([
      msg({ from: { emailAddress: { address: 'shared@example.com' } }, sender: { emailAddress: { address: 'shared@example.com' } }, parentFolderId: 'sent-folder-id' }),
      msg({ from: { emailAddress: { address: 'someone@example.org' } }, sender: { emailAddress: { address: 'someone@example.org' } } }),
    ]);
    expect(messages.map((m) => m.Direction)).toEqual(['Outbound', 'Inbound']);
  });

  it('maps bccRecipients', async () => {
    const { messages } = await getMessagesFor([msg({
      from: { emailAddress: { address: MAILBOX } },
      bccRecipients: [{ emailAddress: { address: 'hidden@example.org' } }, { emailAddress: {} }],
    })]);
    expect(messages[0].BCCRecipients).toEqual(['hidden@example.org']);
  });

  it('does not look up Sent Items when every message is settled by its sender', async () => {
    const { paths } = await getMessagesFor([msg({ from: { emailAddress: { address: MAILBOX } } })]);
    expect(paths.some((p) => p.endsWith('/mailFolders/sentitems'))).toBe(false);
  });

  it('forwards from the mailbox named in ContextData.Email', async () => {
    const post = vi.fn().mockResolvedValue({});
    const paths: string[] = [];
    mockGraphApi.mockImplementation((path: string) => {
      paths.push(path);
      return { post };
    });

    const result = (await provider.ForwardMessage({
      MessageID: 'msg-1',
      ToRecipients: ['to@example.org'],
      ContextData: { Email: 'delegate@example.com' },
    })) as { Success: boolean };

    expect(result.Success).toBe(true);
    expect(paths[0]).toContain(`/${encodeURIComponent('delegate@example.com')}/messages/msg-1/forward`);
  });
});
