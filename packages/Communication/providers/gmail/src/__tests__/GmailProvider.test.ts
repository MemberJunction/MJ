/**
 * Unit tests for the Gmail provider.
 * Tests: credential resolution, email content creation, supported operations.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@memberjunction/communication-types', async () => {
  // Pull the REAL address-list parser (a pure, dependency-free module) directly from the
  // base-types source so the recipient-extraction tests exercise genuine parsing; importing
  // the whole actual package would drag in @memberjunction/core-entities, which this test
  // environment deliberately does not mock.
  // Typed structurally (not via `typeof import(path)`) so the cross-package source file
  // stays out of this package's TS program — a type-level path import violates rootDir.
  const addressUtils = await vi.importActual<{
    ParseEmailAddressList: (headerValue: string | null | undefined) => string[];
  }>('../../../../base-types/src/AddressUtils');
  // Same reasoning for the clause combiner: real, not stubbed, so the composition is exercised.
  const filterUtils = await vi.importActual<{
    CombineFilterClauses: (clauses: (string | null | undefined)[], operator: string) => string;
  }>('../../../../base-types/src/FilterUtils');
  return {
    ...addressUtils,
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

vi.mock('env-var', () => {
  const envMap: Record<string, string> = {
    GMAIL_CLIENT_ID: 'env-client-id',
    GMAIL_CLIENT_SECRET: 'env-client-secret',
    GMAIL_REDIRECT_URI: 'http://localhost:3000/callback',
    GMAIL_REFRESH_TOKEN: 'env-refresh-token',
    GMAIL_SERVICE_ACCOUNT_EMAIL: 'service@example.com',
  };
  return {
    default: {
      get: (key: string) => ({
        default: (def: string) => ({
          asString: () => envMap[key] ?? def,
        }),
      }),
    },
  };
});

vi.mock('dotenv', () => ({
  default: { config: vi.fn() },
}));

const { mockSend, mockMessagesList, mockMessagesGet, mockLabelsList } = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockMessagesList: vi.fn(),
  mockMessagesGet: vi.fn(),
  mockLabelsList: vi.fn(),
}));

vi.mock('googleapis', () => {
  class FakeOAuth2 {
    setCredentials = vi.fn();
  }
  return {
    default: {
      google: {
        auth: {
          OAuth2: FakeOAuth2,
        },
        gmail: vi.fn().mockReturnValue({
          users: {
            getProfile: vi.fn().mockResolvedValue({ data: { emailAddress: 'test@gmail.com' } }),
            messages: {
              send: mockSend,
              list: mockMessagesList,
              get: mockMessagesGet,
              modify: vi.fn().mockResolvedValue({}),
              trash: vi.fn().mockResolvedValue({}),
              delete: vi.fn().mockResolvedValue({}),
            },
            labels: {
              list: mockLabelsList,
            },
            drafts: {
              create: vi.fn().mockResolvedValue({ status: 200, data: { id: 'draft-1' } }),
            },
          },
        }),
      },
    },
  };
});

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { GmailProvider } from '../GmailProvider';
import type { ProcessedMessage, MessageResult } from '@memberjunction/communication-types';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GmailProvider', () => {
  let provider: GmailProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    mockLabelsList.mockResolvedValue({ data: { labels: [] } });
    provider = new GmailProvider();
  });

  describe('getSupportedOperations', () => {
    it('should include all Gmail-supported operations', () => {
      const ops = provider.getSupportedOperations();
      expect(ops).toContain('SendSingleMessage');
      expect(ops).toContain('GetMessages');
      expect(ops).toContain('ForwardMessage');
      expect(ops).toContain('ReplyToMessage');
      expect(ops).toContain('CreateDraft');
      expect(ops).toContain('DeleteMessage');
      expect(ops).toContain('ListFolders');
      expect(ops).toContain('MarkAsRead');
      expect(ops).toContain('ArchiveMessage');
      expect(ops).toContain('SearchMessages');
      expect(ops).toContain('ListAttachments');
      expect(ops).toContain('DownloadAttachment');
    });
  });

  describe('SendSingleMessage', () => {
    it('should send an email successfully', async () => {
      mockSend.mockResolvedValue({ status: 200, statusText: 'OK' });

      const message = {
        From: 'sender@example.com',
        FromName: 'Sender',
        To: 'recipient@example.com',
        ProcessedSubject: 'Test Subject',
        ProcessedBody: 'Hello World',
        ProcessedHTMLBody: '',
        CCRecipients: [],
        BCCRecipients: [],
        ContextData: {},
      } as unknown as ProcessedMessage;

      const result = await provider.SendSingleMessage(message);
      expect(result.Success).toBe(true);
      expect(mockSend).toHaveBeenCalled();
    });

    it('should handle non-success status from Gmail API', async () => {
      mockSend.mockResolvedValue({ status: 500, statusText: 'Internal Server Error' });

      const message = {
        From: 'sender@example.com',
        To: 'recipient@example.com',
        ProcessedSubject: 'Test',
        ProcessedBody: 'Body',
        ProcessedHTMLBody: '',
        CCRecipients: [],
        BCCRecipients: [],
        ContextData: {},
      } as unknown as ProcessedMessage;

      const result = await provider.SendSingleMessage(message);
      expect(result.Success).toBe(false);
    });

    it('should handle send errors gracefully', async () => {
      mockSend.mockRejectedValue(new Error('API quota exceeded'));

      const message = {
        From: 'sender@example.com',
        To: 'recipient@example.com',
        ProcessedSubject: 'Test',
        ProcessedBody: 'Body',
        ProcessedHTMLBody: '',
        CCRecipients: [],
        BCCRecipients: [],
        ContextData: {},
      } as unknown as ProcessedMessage;

      const result = await provider.SendSingleMessage(message);
      expect(result.Success).toBe(false);
      expect(result.Error).toContain('API quota exceeded');
    });
  });

  describe('credential resolution', () => {
    it('should return failure when required credentials are missing', async () => {
      const message = {
        From: 'sender@example.com',
        To: 'recipient@example.com',
        ProcessedSubject: 'Test',
        ProcessedBody: 'Body',
        ProcessedHTMLBody: '',
        CCRecipients: [],
        BCCRecipients: [],
        ContextData: {},
      } as unknown as ProcessedMessage;

      // SendSingleMessage catches the error internally
      const result = await provider.SendSingleMessage(message, {
        disableEnvironmentFallback: true,
      });
      expect(result.Success).toBe(false);
      expect(result.Error).toContain('Missing required credential');
    });
  });

  describe('GetMessages body extraction', () => {
    // Gmail returns part data as base64url; encode helper mirrors that.
    const b64url = (s: string) => Buffer.from(s, 'utf-8').toString('base64url');

    /**
     * Drives a single message payload through the public GetMessages() path
     * and returns the extracted Body. The Gmail API flow is list() -> get().
     */
    const getBodyFor = async (payload: Record<string, unknown>): Promise<string> => {
      mockMessagesList.mockResolvedValue({ data: { messages: [{ id: 'msg-1' }] } });
      mockMessagesGet.mockResolvedValue({
        data: { id: 'msg-1', threadId: 'thread-1', payload },
      });

      const result = await provider.GetMessages({ NumMessages: 1 } as never);
      expect(result.Success).toBe(true);
      expect(result.Messages).toHaveLength(1);
      return result.Messages![0].Body;
    };

    it('extracts a single-part text/plain body (payload.body.data)', async () => {
      const body = await getBodyFor({
        mimeType: 'text/plain',
        headers: [{ name: 'From', value: 'a@example.com' }],
        body: { data: b64url('Hello plain world') },
      });
      expect(body).toBe('Hello plain world');
    });

    it('extracts body from multipart/alternative (prefers text/html)', async () => {
      const body = await getBodyFor({
        mimeType: 'multipart/alternative',
        headers: [],
        parts: [
          { mimeType: 'text/plain', body: { data: b64url('plain version') } },
          { mimeType: 'text/html', body: { data: b64url('<p>html version</p>') } },
        ],
      });
      expect(body).toBe('<p>html version</p>');
    });

    it('extracts the nested body from multipart/related with an inline image (the failing case)', async () => {
      const body = await getBodyFor({
        mimeType: 'multipart/related',
        headers: [],
        parts: [
          {
            mimeType: 'multipart/alternative',
            parts: [
              { mimeType: 'text/plain', body: { data: b64url('plain body') } },
              { mimeType: 'text/html', body: { data: b64url('<p>body with <img src="cid:logo"></p>') } },
            ],
          },
          {
            mimeType: 'image/png',
            filename: 'logo.png',
            body: { attachmentId: 'att-1', size: 1234 },
          },
        ],
      });
      expect(body).toBe('<p>body with <img src="cid:logo"></p>');
    });

    it('extracts body from multipart/mixed and ignores the attachment part', async () => {
      const body = await getBodyFor({
        mimeType: 'multipart/mixed',
        headers: [],
        parts: [
          {
            mimeType: 'multipart/alternative',
            parts: [
              { mimeType: 'text/plain', body: { data: b64url('plain body') } },
              { mimeType: 'text/html', body: { data: b64url('<p>real body</p>') } },
            ],
          },
          {
            mimeType: 'application/pdf',
            filename: 'doc.pdf',
            body: { attachmentId: 'att-2', size: 4096 },
          },
        ],
      });
      expect(body).toBe('<p>real body</p>');
    });

    it('extracts body from an HTML-only message (no text/plain part)', async () => {
      const body = await getBodyFor({
        mimeType: 'multipart/alternative',
        headers: [],
        parts: [
          { mimeType: 'text/html', body: { data: b64url('<h1>html only</h1>') } },
        ],
      });
      expect(body).toBe('<h1>html only</h1>');
    });

    it('decodes base64url payloads containing - and _ characters cleanly', async () => {
      // A string whose base64url encoding contains both '-' and '_'.
      const original = 'subjects??>>';
      const encoded = Buffer.from(original, 'utf-8').toString('base64url');
      expect(encoded).toMatch(/[-_]/); // guard: fixture actually exercises base64url alphabet
      const body = await getBodyFor({
        mimeType: 'text/plain',
        headers: [],
        body: { data: encoded },
      });
      expect(body).toBe(original);
    });

    it('returns empty string when no text part exists anywhere', async () => {
      const body = await getBodyFor({
        mimeType: 'multipart/mixed',
        headers: [],
        parts: [
          { mimeType: 'image/png', filename: 'a.png', body: { attachmentId: 'att-3', size: 10 } },
        ],
      });
      expect(body).toBe('');
    });
  });

  describe('GetMessages recipient extraction', () => {
    const b64url = (s: string) => Buffer.from(s, 'utf-8').toString('base64url');

    /**
     * Drives a single message with the given headers through the public GetMessages()
     * path and returns the normalized message. Flow mirrors the body-extraction harness.
     */
    const getMessageFor = async (headers: Array<{ name: string; value: string }>) => {
      mockMessagesList.mockResolvedValue({ data: { messages: [{ id: 'msg-1' }] } });
      mockMessagesGet.mockResolvedValue({
        data: {
          id: 'msg-1',
          threadId: 'thread-1',
          payload: { mimeType: 'text/plain', headers, body: { data: b64url('hello') } },
        },
      });

      const result = await provider.GetMessages({ NumMessages: 1 } as never);
      expect(result.Success).toBe(true);
      expect(result.Messages).toHaveLength(1);
      return result.Messages![0];
    };

    it('populates ToRecipients and CCRecipients as bare addresses', async () => {
      const message = await getMessageFor([
        { name: 'From', value: 'assistant@example.com' },
        { name: 'To', value: 'us@example.org, other@example.com' },
        { name: 'Cc', value: 'leader@example.com, staff@example.org' },
      ]);
      expect(message.ToRecipients).toEqual(['us@example.org', 'other@example.com']);
      expect(message.CCRecipients).toEqual(['leader@example.com', 'staff@example.org']);
    });

    it('normalizes display-name forms, including quoted names with commas', async () => {
      const message = await getMessageFor([
        { name: 'From', value: 'assistant@example.com' },
        { name: 'To', value: '"Doe, Jane" <jane@example.com>, Bob Smith <bob@example.com>' },
        { name: 'Cc', value: 'Leader <leader@example.com>' },
      ]);
      expect(message.ToRecipients).toEqual(['jane@example.com', 'bob@example.com']);
      expect(message.CCRecipients).toEqual(['leader@example.com']);
    });

    it('returns empty arrays when To/Cc headers are absent', async () => {
      const message = await getMessageFor([{ name: 'From', value: 'assistant@example.com' }]);
      expect(message.ToRecipients).toEqual([]);
      expect(message.CCRecipients).toEqual([]);
    });

    it('leaves the legacy To field as the raw header value', async () => {
      const rawTo = '"Doe, Jane" <jane@example.com>, bob@example.com';
      const message = await getMessageFor([
        { name: 'From', value: 'assistant@example.com' },
        { name: 'To', value: rawTo },
      ]);
      expect(message.To).toBe(rawTo);
    });
  });

  describe('ReplyToMessage', () => {
    it('should return error when MessageID is missing', async () => {
      const result = await provider.ReplyToMessage({
        MessageID: '',
        Message: {} as ProcessedMessage,
      });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Message ID not provided');
    });
  });

  describe('ForwardMessage', () => {
    it('should return error when MessageID is missing', async () => {
      const result = await provider.ForwardMessage({
        MessageID: '',
        ToRecipients: ['r@example.com'],
      });
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Message ID not provided');
    });
  });

  describe('GetMessages narrowing — what actually reaches Gmail', () => {
    /** Runs GetMessages and hands back the `q` search expression the Gmail client was given. */
    const queryFor = async (params: Record<string, unknown>): Promise<{ q: string; applied: unknown }> => {
      mockMessagesList.mockResolvedValue({ data: { messages: [] } });
      const result = await provider.GetMessages({ NumMessages: 10, ...params } as never);
      const call = mockMessagesList.mock.calls[mockMessagesList.mock.calls.length - 1][0] as { q: string };
      return { q: call.q, applied: (result as { AppliedFilters?: unknown }).AppliedFilters };
    };

    it('asks for everything when the caller narrows nothing', async () => {
      const { q } = await queryFor({});
      expect(q).toBe('');
    });

    it('pushes UnreadOnly down as a search operator', async () => {
      const { q } = await queryFor({ UnreadOnly: true });
      expect(q).toBe('is:unread');
    });

    describe('date bounds use epoch seconds, not the day-granular date form', () => {
      /**
       * `after:2026/08/30` is a DAY in the mailbox's own timezone, which would move an
       * instant-based bound by up to a day without saying so. Epoch seconds are exact.
       */
      it('sends ReceivedAfter as epoch seconds', async () => {
        const when = new Date('2026-08-30T12:00:00.000Z');
        const { q } = await queryFor({ ReceivedAfter: when });
        expect(q).toBe(`after:${Math.floor(when.getTime() / 1000) - 1}`);
      });

      it('widens the lower bound by one second so an INCLUSIVE bound stays inclusive', async () => {
        // Gmail's after: is exclusive; the param is documented inclusive. Erring wide returns the
        // boundary message, which a caller de-duplicates. Erring narrow loses it silently.
        const when = new Date('2026-08-30T12:00:00.000Z');
        const { q } = await queryFor({ ReceivedAfter: when });
        const sent = Number(q.split(':')[1]);
        expect(sent).toBeLessThan(Math.floor(when.getTime() / 1000));
      });

      it('widens the upper bound in the other direction, for the same reason', async () => {
        const when = new Date('2026-08-31T00:00:00.000Z');
        const { q } = await queryFor({ ReceivedBefore: when });
        const sent = Number(q.split(':')[1]);
        expect(sent).toBeGreaterThan(Math.floor(when.getTime() / 1000));
      });
    });

    describe('a caller-supplied ContextData.query NARROWS, it does not replace', () => {
      /**
       * THE REGRESSION. `query = params.ContextData.query` overwrote whatever had been built, so
       * asking for unread mail plus a custom expression silently returned read mail.
       */
      it('keeps UnreadOnly when a custom query is also supplied', async () => {
        const { q } = await queryFor({ UnreadOnly: true, ContextData: { query: 'from:a@b.com' } });
        expect(q).toContain('is:unread');
        expect(q).toContain('from:a@b.com');
        expect(q).toBe('is:unread from:a@b.com');
      });

      it('keeps the date bound too', async () => {
        const when = new Date('2026-08-30T00:00:00.000Z');
        const { q } = await queryFor({ ReceivedAfter: when, ContextData: { query: 'has:attachment' } });
        expect(q).toBe(`after:${Math.floor(when.getTime() / 1000) - 1} has:attachment`);
      });
    });

    it('reports exactly which narrowings it applied', async () => {
      const { applied } = await queryFor({ ReceivedAfter: new Date('2026-08-30T00:00:00.000Z'), UnreadOnly: true });
      expect(applied).toEqual({
        ReceivedAfter: true,
        ReceivedBefore: false,
        UnreadOnly: true,
        IncludeFolders: false,
        ExcludeFolders: false,
      });
    });

    it('declares all retrieval capabilities, because Gmail filters date, unread, and folder server-side', async () => {
      expect(provider.MessageRetrieval).toEqual({
        FilterByReceivedDate: true,
        FilterByUnread: true,
        FilterByFolder: true,
      });
    });
  });

  describe('GetMessages folder/label filtering (IncludeFolders / ExcludeFolders)', () => {
    const sampleLabels = [
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'SENT', name: 'SENT', type: 'system' },
      { id: 'TRASH', name: 'TRASH', type: 'system' },
      { id: 'SPAM', name: 'SPAM', type: 'system' },
      { id: 'Label_1', name: 'GitHub', type: 'user' },
      { id: 'Label_2', name: 'Work/Projects', type: 'user' },
      { id: 'Label_3', name: 'Newsletters', type: 'user' },
      { id: 'Label_4', name: 'Team\\Ops "Alerts"', type: 'user' },
    ];

    beforeEach(() => {
      mockLabelsList.mockResolvedValue({ data: { labels: sampleLabels } });
      mockMessagesList.mockResolvedValue({ data: { messages: [] } });
    });

    it('pushes a single system IncludeFolders alias down as in:inbox', async () => {
      const result = await provider.GetMessages({ NumMessages: 10, IncludeFolders: ['Inbox'] });
      expect(result.Success).toBe(true);
      const call = mockMessagesList.mock.calls.at(-1)?.[0] as { q: string; includeSpamTrash?: boolean };
      expect(call.q).toBe('in:inbox');
      expect(call.includeSpamTrash).toBeUndefined();
      expect(result.AppliedFilters).toEqual({
        ReceivedAfter: false,
        ReceivedBefore: false,
        UnreadOnly: false,
        IncludeFolders: true,
        ExcludeFolders: false,
      });
    });

    it('pushes multiple IncludeFolders (system + custom labels) down as an OR group', async () => {
      const result = await provider.GetMessages({
        NumMessages: 10,
        IncludeFolders: ['Inbox', 'GitHub', 'Work/Projects'],
      });
      expect(result.Success).toBe(true);
      const call = mockMessagesList.mock.calls.at(-1)?.[0] as { q: string };
      expect(call.q).toBe('(in:inbox OR label:"GitHub" OR label:"Work/Projects")');
      expect(result.AppliedFilters?.IncludeFolders).toBe(true);
    });

    it('pushes ExcludeFolders down as negated label terms alongside IncludeFolders and UnreadOnly', async () => {
      const result = await provider.GetMessages({
        NumMessages: 10,
        UnreadOnly: true,
        IncludeFolders: ['Inbox'],
        ExcludeFolders: ['GitHub', 'Newsletters', 'Trash'],
      });
      expect(result.Success).toBe(true);
      const call = mockMessagesList.mock.calls.at(-1)?.[0] as { q: string };
      expect(call.q).toBe('is:unread in:inbox -label:"GitHub" -label:"Newsletters" -in:trash');
      expect(result.AppliedFilters).toEqual({
        ReceivedAfter: false,
        ReceivedBefore: false,
        UnreadOnly: true,
        IncludeFolders: true,
        ExcludeFolders: true,
      });
    });

    it('sets includeSpamTrash=true when Trash or Spam is explicitly included', async () => {
      const result = await provider.GetMessages({ NumMessages: 10, IncludeFolders: ['Spam'] });
      expect(result.Success).toBe(true);
      const call = mockMessagesList.mock.calls.at(-1)?.[0] as { q: string; includeSpamTrash?: boolean };
      expect(call.q).toBe('in:spam');
      expect(call.includeSpamTrash).toBe(true);
    });

    it('fails cleanly without leaking unfiltered mailbox when IncludeFolders cannot be resolved', async () => {
      const result = await provider.GetMessages({ NumMessages: 10, IncludeFolders: ['NonExistentLabel'] });
      expect(result.Success).toBe(false);
      expect(result.Messages).toEqual([]);
      expect(result.ErrorMessage).toContain('NonExistentLabel');
      expect(result.AppliedFilters?.IncludeFolders).toBe(false);
      expect(mockMessagesList).not.toHaveBeenCalled();
    });

    it('short-circuits with empty messages when IncludeFolders and ExcludeFolders cancel out', async () => {
      const result = await provider.GetMessages({
        NumMessages: 10,
        IncludeFolders: ['GitHub'],
        ExcludeFolders: ['GitHub'],
      });
      expect(result.Success).toBe(true);
      expect(result.Messages).toEqual([]);
      expect(result.AppliedFilters?.IncludeFolders).toBe(true);
      expect(result.AppliedFilters?.ExcludeFolders).toBe(true);
      expect(mockMessagesList).not.toHaveBeenCalled();
    });

    it('populates FolderID and FolderName on returned messages from Gmail labelIds', async () => {
      const b64url = (s: string) => Buffer.from(s, 'utf-8').toString('base64url');
      mockMessagesList.mockResolvedValue({ data: { messages: [{ id: 'msg-1' }, { id: 'msg-2' }] } });
      mockMessagesGet
        .mockResolvedValueOnce({
          data: {
            id: 'msg-1',
            threadId: 'th-1',
            labelIds: ['UNREAD', 'INBOX'],
            payload: {
              mimeType: 'text/plain',
              headers: [{ name: 'From', value: 'a@example.com' }, { name: 'Subject', value: 'Direct Inbox' }],
              body: { data: b64url('hello') },
            },
          },
        })
        .mockResolvedValueOnce({
          data: {
            id: 'msg-2',
            threadId: 'th-2',
            labelIds: ['INBOX', 'Label_1'],
            payload: {
              mimeType: 'text/plain',
              headers: [{ name: 'From', value: 'notifications@github.com' }, { name: 'Subject', value: 'PR Review' }],
              body: { data: b64url('review') },
            },
          },
        });

      const result = await provider.GetMessages({ NumMessages: 10, IncludeFolders: ['Inbox', 'GitHub'] });
      expect(result.Success).toBe(true);
      expect(result.Messages).toHaveLength(2);
      expect(result.Messages[0].FolderID).toBe('INBOX');
      expect(result.Messages[0].FolderName).toBe('Inbox');
      // Both INBOX and Label_1 are in IncludeFolders; preferred order picks INBOX first
      expect(result.Messages[1].FolderID).toBe('INBOX');
      expect(result.Messages[1].FolderName).toBe('Inbox');

      // When filtering specifically for GitHub, FolderID/FolderName reflect Label_1 / GitHub
      mockMessagesList.mockResolvedValue({ data: { messages: [{ id: 'msg-2' }] } });
      mockMessagesGet.mockResolvedValueOnce({
        data: {
          id: 'msg-2',
          threadId: 'th-2',
          labelIds: ['INBOX', 'Label_1'],
          payload: {
            mimeType: 'text/plain',
            headers: [{ name: 'From', value: 'notifications@github.com' }, { name: 'Subject', value: 'PR Review' }],
            body: { data: b64url('review') },
          },
        },
      });
      const ghOnly = await provider.GetMessages({ NumMessages: 10, IncludeFolders: ['GitHub'] });
      expect(ghOnly.Messages[0].FolderID).toBe('Label_1');
      expect(ghOnly.Messages[0].FolderName).toBe('GitHub');
    });

    it('escapes backslashes before double quotes in Gmail label query terms', async () => {
      const result = await provider.GetMessages({
        NumMessages: 10,
        IncludeFolders: ['Team\\Ops "Alerts"'],
      });
      expect(result.Success).toBe(true);
      const call = mockMessagesList.mock.calls.at(-1)?.[0] as { q: string };
      expect(call.q).toBe('label:"Team\\\\Ops \\"Alerts\\""');
    });
  });
});
