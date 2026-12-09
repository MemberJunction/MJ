import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
    mockLabelsList,
    mockLabelsCreate,
    mockMessagesGet,
    mockMessagesModify,
    mockMessagesBatchModify,
    mockMessagesTrash,
    mockCalendarEventsInsert,
} = vi.hoisted(() => ({
    mockLabelsList: vi.fn(),
    mockLabelsCreate: vi.fn(),
    mockMessagesGet: vi.fn(),
    mockMessagesModify: vi.fn(),
    mockMessagesBatchModify: vi.fn(),
    mockMessagesTrash: vi.fn(),
    mockCalendarEventsInsert: vi.fn(),
}));

vi.mock('googleapis', () => {
    const googleObj = {
        auth: {
            OAuth2: class {
                setCredentials = vi.fn();
            },
        },
        gmail: () => ({
            users: {
                labels: {
                    list: mockLabelsList,
                    create: mockLabelsCreate,
                    get: vi.fn(),
                },
                messages: {
                    get: mockMessagesGet,
                    modify: mockMessagesModify,
                    batchModify: mockMessagesBatchModify,
                    trash: mockMessagesTrash,
                    delete: vi.fn(),
                    batchDelete: vi.fn(),
                },
            },
        }),
        calendar: () => ({
            events: {
                insert: mockCalendarEventsInsert,
            },
        }),
    };
    return { default: { google: googleObj }, google: googleObj };
});
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogError: vi.fn(), LogStatus: vi.fn() };
});
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

import { GmailProvider } from '../GmailProvider';

describe('GmailProvider — CreateFolder, Batch Organization & Structured Errors', () => {
    let provider: GmailProvider;
    const creds = {
        delegatedAccessToken: 'google-access-token',
        disableEnvironmentFallback: true,
    };

    beforeEach(() => {
        vi.clearAllMocks();
        provider = new GmailProvider();
    });

    it('declares CreateFolder in getSupportedOperations()', () => {
        expect(provider.getSupportedOperations()).toContain('CreateFolder');
    });

    it('CreateFolder supports nested ParentFolderName/FolderName and IfNotExists idempotency', async () => {
        mockLabelsList.mockResolvedValueOnce({
            data: { labels: [{ id: 'Label_1', name: 'Work/Low Priority', type: 'user' }] },
        });

        const existing = await provider.CreateFolder(
            { FolderName: 'Low Priority', ParentFolderName: 'Work', IfNotExists: true },
            creds
        );
        expect(existing.Success).toBe(true);
        expect(existing.AlreadyExisted).toBe(true);
        expect(existing.Folder?.ID).toBe('Label_1');
        expect(mockLabelsCreate).not.toHaveBeenCalled();

        mockLabelsList.mockResolvedValueOnce({ data: { labels: [] } });
        mockLabelsCreate.mockResolvedValueOnce({
            data: { id: 'Label_2', name: 'Work/Newsletters', type: 'user' },
        });
        const created = await provider.CreateFolder(
            { FolderName: 'Newsletters', ParentFolderName: 'Work', IfNotExists: true },
            creds
        );
        expect(created.Success).toBe(true);
        expect(created.AlreadyExisted).toBe(false);
        expect(created.Folder?.ID).toBe('Label_2');
        expect(mockLabelsCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: 'me',
                requestBody: expect.objectContaining({ name: 'Work/Newsletters' }),
            })
        );
    });

    it('MoveMessage uses users.messages.batchModify for multiple MessageIDs with DestinationFolderName + CreateFolderIfMissing', async () => {
        mockLabelsList
            .mockResolvedValueOnce({ data: { labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] } })
            .mockResolvedValueOnce({ data: { labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] } });
        mockLabelsCreate.mockResolvedValueOnce({
            data: { id: 'Label_LP', name: 'Low Priority', type: 'user' },
        });
        mockMessagesBatchModify.mockResolvedValueOnce({ data: {} });

        const res = await provider.MoveMessage(
            {
                MessageIDs: ['g1', 'g2', 'g3', 'g4'],
                DestinationFolderName: 'Low Priority',
                CreateFolderIfMissing: true,
            },
            creds
        );

        expect(res.Success).toBe(true);
        expect(res.MovedCount).toBe(4);
        expect(res.DestinationFolder?.ID).toBe('Label_LP');
        expect(mockMessagesBatchModify).toHaveBeenCalledTimes(1);
        expect(mockMessagesBatchModify).toHaveBeenCalledWith({
            userId: 'me',
            requestBody: expect.objectContaining({
                ids: ['g1', 'g2', 'g3', 'g4'],
                addLabelIds: ['Label_LP'],
                removeLabelIds: expect.arrayContaining(['INBOX']),
            }),
        });
    });

    it('ArchiveMessage uses batchModify for multiple IDs and normalizes 403 insufficientPermissions', async () => {
        mockMessagesBatchModify.mockResolvedValueOnce({ data: {} });
        const ok = await provider.ArchiveMessage({ MessageIDs: ['g1', 'g2'] }, creds);
        expect(ok.Success).toBe(true);
        expect(ok.ArchivedCount).toBe(2);

        mockMessagesBatchModify.mockRejectedValueOnce({
            code: 403,
            response: {
                status: 403,
                data: {
                    error: {
                        code: 403,
                        status: 'PERMISSION_DENIED',
                        message: 'Request had insufficient authentication scopes.',
                        errors: [{ reason: 'insufficientPermissions' }],
                    },
                },
            },
        });
        const denied = await provider.ArchiveMessage({ MessageIDs: ['g1', 'g2'] }, creds);
        expect(denied.Success).toBe(false);
        expect(denied.StructuredError?.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(denied.StructuredError?.MissingScopes).toEqual(['https://www.googleapis.com/auth/gmail.modify']);
        expect(denied.StructuredError?.RemediationKind).toBe('oauth_incremental_consent');
    });

    it('normalizes Google Calendar 403 ACCESS_TOKEN_SCOPE_INSUFFICIENT on CreateCalendarEvent', async () => {
        mockCalendarEventsInsert.mockRejectedValueOnce({
            response: {
                status: 403,
                data: {
                    error: {
                        code: 403,
                        message: 'Insufficient Permission',
                        details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
                    },
                },
            },
        });
        const res = await provider.CreateCalendarEvent(
            {
                Identifier: 'primary',
                Subject: 'Demo',
                StartTime: new Date('2026-12-08T10:00:00Z'),
                EndTime: new Date('2026-12-08T10:30:00Z'),
            },
            creds
        );
        expect(res.Success).toBe(false);
        expect(res.StructuredError?.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(res.StructuredError?.MissingScopes).toEqual(['https://www.googleapis.com/auth/calendar.events']);
    });

    it('matches non-UUID Gmail label IDs with exact string equality in CreateFolder and ListFolders', async () => {
        mockLabelsList.mockResolvedValueOnce({
            data: {
                labels: [
                    { id: 'Label_1', name: 'Clients', type: 'user' },
                    { id: 'Label_2', name: 'Clients/VIP', type: 'user' },
                    { id: 'label_1', name: 'Other', type: 'user' },
                ],
            },
        });
        mockLabelsCreate.mockResolvedValueOnce({
            data: { id: 'Label_3', name: 'Clients/Urgent', type: 'user' },
        });

        const created = await provider.CreateFolder(
            { FolderName: 'Urgent', ParentFolderID: 'Label_1', IfNotExists: true },
            creds
        );
        expect(created.Success).toBe(true);
        expect(created.Folder?.Name).toBe('Clients/Urgent');

        mockLabelsList.mockResolvedValueOnce({
            data: {
                labels: [
                    { id: 'Label_1', name: 'Clients', type: 'user' },
                    { id: 'Label_2', name: 'Clients/VIP', type: 'user' },
                    { id: 'Label_4', name: 'Personal', type: 'user' },
                ],
            },
        });
        const listed = await provider.ListFolders({ ParentFolderID: 'Label_1' }, creds);
        expect(listed.Success).toBe(true);
        expect(listed.Folders?.map((f) => f.ID)).toEqual(['Label_2']);
    });

    it('preserves partial MovedCount and FailedMessageIDs when a second batchModify chunk fails', async () => {
        const ids = Array.from({ length: 1002 }, (_, idx) => `msg-${idx + 1}`);
        mockMessagesBatchModify
            .mockResolvedValueOnce({ data: {} })
            .mockRejectedValueOnce({
                code: 403,
                response: {
                    status: 403,
                    data: {
                        error: {
                            code: 403,
                            message: 'Request had insufficient authentication scopes.',
                            errors: [{ reason: 'insufficientPermissions' }],
                        },
                    },
                },
            });

        const res = await provider.MoveMessage(
            { MessageIDs: ids, DestinationFolderID: 'Label_LP' },
            creds
        );
        expect(res.Success).toBe(false);
        expect(res.MovedCount).toBe(1000);
        expect(res.FailedMessageIDs).toHaveLength(2);
        expect(res.StructuredError?.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
    });
});
