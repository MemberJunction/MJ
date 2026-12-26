import { describe, expect, it, vi } from 'vitest';
import { CompositeKey } from '@memberjunction/core';
import type { CapturedAttachment } from '@/data/services/attachment-meta';
import {
    AttachmentUploadService,
    ClassifyUploadHttpFailure,
    CreateMobileAttachmentUploadService,
    DEFAULT_MAX_ATTACHMENT_BYTES,
    FormatUploadProgressLabel,
    IsActiveUploadPhase,
    IsMimeTypeAllowed,
    JoinAttachmentApiUrl,
    MjApiAttachmentUploadTransport,
    NormalizeMimeType,
    ResolveAttachmentApiBaseUrl,
    ValidateAttachmentForUpload,
    type AttachmentUploadProgress,
    type IAttachmentUploadTransport,
} from '@/data/services/attachment-upload-service';

function makeAttachment(overrides: Partial<CapturedAttachment> = {}): CapturedAttachment {
    return {
        uri: 'file:///tmp/photo.jpg',
        name: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 2048,
        kind: 'image',
        ...overrides,
    };
}

describe('attachment validation & MIME allowlist', () => {
    it('normalizes MIME types and enforces the allowlist', () => {
        expect(NormalizeMimeType('Image/PNG; charset=utf-8')).toBe('image/png');
        expect(IsMimeTypeAllowed('application/pdf')).toBe(true);
        expect(IsMimeTypeAllowed('image/jpeg; boundary=1')).toBe(true);
        expect(IsMimeTypeAllowed('application/rtf')).toBe(true);
        expect(IsMimeTypeAllowed('application/zip')).toBe(true);
        expect(IsMimeTypeAllowed('application/x-msdownload')).toBe(false);
        expect(IsMimeTypeAllowed('text/html')).toBe(false);
        expect(IsMimeTypeAllowed('image/svg+xml', ['image/*'])).toBe(true);
    });

    it('rejects disallowed MIME types, empty/negative sizes, and files exceeding MaxBytes', () => {
        const exe = ValidateAttachmentForUpload(
            makeAttachment({ name: 'malware.exe', mimeType: 'application/x-msdownload' }),
            100,
        );
        expect(exe.Valid).toBe(false);
        if (!exe.Valid) expect(exe.Reason).toBe('invalid-mime');

        const zero = ValidateAttachmentForUpload(makeAttachment(), 0);
        expect(zero.Valid).toBe(false);
        if (!zero.Valid) expect(zero.Reason).toBe('invalid');

        const neg = ValidateAttachmentForUpload(makeAttachment(), -10);
        expect(neg.Valid).toBe(false);

        const oversized = ValidateAttachmentForUpload(makeAttachment(), DEFAULT_MAX_ATTACHMENT_BYTES + 1);
        expect(oversized.Valid).toBe(false);
        if (!oversized.Valid) {
            expect(oversized.Reason).toBe('too-large');
            expect(oversized.Message).toContain('25 MB');
        }

        const customLimit = ValidateAttachmentForUpload(makeAttachment(), 5000, { MaxBytes: 4096 });
        expect(customLimit.Valid).toBe(false);
        if (!customLimit.Valid) expect(customLimit.Reason).toBe('too-large');
    });

    it('classifies HTTP error statuses cleanly with retryability metadata', () => {
        expect(ClassifyUploadHttpFailure(401)).toMatchObject({ Reason: 'permission-denied', Retryable: false });
        expect(ClassifyUploadHttpFailure(403)).toMatchObject({ Reason: 'permission-denied', Retryable: false });
        expect(ClassifyUploadHttpFailure(413)).toMatchObject({ Reason: 'too-large', Retryable: false });
        expect(ClassifyUploadHttpFailure(415)).toMatchObject({ Reason: 'invalid-mime', Retryable: false });
        expect(ClassifyUploadHttpFailure(429)).toMatchObject({ Reason: 'network-error', Retryable: true });
        expect(ClassifyUploadHttpFailure(503)).toMatchObject({ Reason: 'network-error', Retryable: true });
        expect(ClassifyUploadHttpFailure(400)).toMatchObject({ Reason: 'network-error', Retryable: false });
    });
});

describe('AttachmentUploadService', () => {
    it('routes small chat attachments inline without invoking the non-inline transport', async () => {
        const transport: IAttachmentUploadTransport = {
            RequestUploadSlot: vi.fn(),
            FinalizeUpload: vi.fn(),
        };
        const inlineSave = vi.fn(async () => ({
            ok: true as const,
            attachmentId: 'att-inline-1',
            storedInline: true,
        }));
        const progress: AttachmentUploadProgress[] = [];

        const service = new AttachmentUploadService({
            Transport: transport,
            InlineSaveFn: inlineSave,
        });

        const result = await service.Upload({
            Attachment: makeAttachment({ size: 1024 }),
            SizeBytes: 1024,
            ConversationDetailId: 'detail-1',
            GetBase64: async () => 'Zm9vYmFy',
            GetBytes: async () => new Uint8Array([1, 2, 3]),
            OnProgress: (p) => progress.push(p),
        });

        expect(result).toEqual({
            Ok: true,
            Mode: 'inline',
            AttachmentId: 'att-inline-1',
            SizeBytes: 1024,
            MimeType: 'image/jpeg',
        });
        expect(inlineSave).toHaveBeenCalledTimes(1);
        expect(transport.RequestUploadSlot).not.toHaveBeenCalled();
        expect(progress.map((p) => p.Phase)).toEqual(['validating', 'inline', 'completed']);
        expect(progress.at(-1)?.Percent).toBe(100);
    });

    it('routes files exceeding inline threshold (or agent override) via signed-URL PUT with progress', async () => {
        const progress: AttachmentUploadProgress[] = [];
        const inlineSave = vi.fn();
        const attachFileId = vi.fn(async () => ({
            ok: true as const,
            attachmentId: 'att-file-1',
            storedInline: false,
            fileId: 'file-uuid-1',
        }));

        const transport: IAttachmentUploadTransport = {
            RequestUploadSlot: vi.fn(async () => ({
                Mode: 'signed-url' as const,
                UploadUrl: 'https://storage.acme.org/presigned/doc.pdf?sig=abc',
                Method: 'PUT' as const,
                Headers: { 'x-amz-acl': 'private' },
                ProviderKey: 'uploads/doc.pdf',
            })),
            FinalizeUpload: vi.fn(async () => ({
                FileId: 'file-uuid-1',
                ProviderKey: 'uploads/doc.pdf',
            })),
        };

        const service = new AttachmentUploadService({
            Transport: transport,
            DefaultInlineThresholdBytes: 1024,
            InlineSaveFn: inlineSave,
            AttachFileIdFn: attachFileId,
            HttpUploadFn: async (req) => {
                expect(req.Method).toBe('PUT');
                expect(req.Headers['Content-Type']).toBe('application/pdf');
                expect(req.Headers['x-amz-acl']).toBe('private');
                req.OnByteProgress?.(1024, 2048);
                req.OnByteProgress?.(2048, 2048);
                return { Ok: true, Status: 200, BodyText: '' };
            },
        });

        const result = await service.Upload({
            Attachment: makeAttachment({ name: 'report.pdf', mimeType: 'application/pdf', kind: 'document' }),
            SizeBytes: 2048,
            ConversationDetailId: 'detail-42',
            GetBytes: async () => new Uint8Array(2048),
            OnProgress: (p) => progress.push(p),
        });

        expect(result).toEqual({
            Ok: true,
            Mode: 'signed-url',
            AttachmentId: 'att-file-1',
            FileId: 'file-uuid-1',
            ProviderKey: 'uploads/doc.pdf',
            SizeBytes: 2048,
            MimeType: 'application/pdf',
        });
        expect(inlineSave).not.toHaveBeenCalled();
        expect(attachFileId).toHaveBeenCalledWith(
            'detail-42',
            expect.objectContaining({ name: 'report.pdf', mimeType: 'application/pdf' }),
            'file-uuid-1',
            2048,
            undefined,
        );
        expect(progress.map((p) => p.Phase)).toEqual([
            'validating',
            'negotiating',
            'uploading',
            'uploading',
            'uploading',
            'finalizing',
            'completed',
        ]);
        expect(progress[3].Percent).toBe(50);
        expect(progress.at(-1)?.Percent).toBe(100);
    });

    it('honors agent inline threshold override and supports entity record attachment linking', async () => {
        const linkRecord = vi.fn(async () => true);
        const transport: IAttachmentUploadTransport = {
            RequestUploadSlot: vi.fn(async () => ({
                Mode: 'proxy' as const,
                UploadUrl: 'https://api.acme.org/media/upload-stage',
                Method: 'POST' as const,
            })),
            FinalizeUpload: vi.fn(async () => ({ FileId: 'file-rec-1' })),
        };

        const service = new AttachmentUploadService({
            Transport: transport,
            LinkRecordFn: linkRecord,
            HttpUploadFn: async () => ({
                Ok: true,
                Status: 200,
                BodyText: JSON.stringify({ UploadToken: 'upt_123' }),
            }),
        });

        const key = new CompositeKey([{ FieldName: 'ID', Value: 'rec-99' }]);
        const result = await service.Upload({
            Attachment: makeAttachment({ size: 200 }),
            SizeBytes: 200,
            AgentInlineThresholdBytes: 50,
            EntityRecordTarget: { EntityName: 'Contacts', RecordKey: key },
            GetBytes: async () => new Uint8Array(200),
        });

        expect(result).toMatchObject({ Ok: true, Mode: 'proxy', FileId: 'file-rec-1' });
        expect(linkRecord).toHaveBeenCalledWith('file-rec-1', 'Contacts', key, undefined);
    });

    it('returns clean cancelled result when AbortSignal fires before or during upload', async () => {
        const preAborted = new AbortController();
        preAborted.abort();
        const requestSlot = vi.fn();

        const service = new AttachmentUploadService({
            Transport: {
                RequestUploadSlot: requestSlot,
                FinalizeUpload: vi.fn(),
            },
        });

        const preRes = await service.Upload({
            Attachment: makeAttachment(),
            SizeBytes: 1024,
            Signal: preAborted.signal,
        });
        expect(preRes).toEqual({
            Ok: false,
            Reason: 'cancelled',
            Message: 'The upload was cancelled.',
            Retryable: false,
        });
        expect(requestSlot).not.toHaveBeenCalled();

        // Mid-upload abort
        const midController = new AbortController();
        const progress: AttachmentUploadProgress[] = [];
        const midService = new AttachmentUploadService({
            DefaultInlineThresholdBytes: 10,
            Transport: {
                RequestUploadSlot: async () => ({
                    Mode: 'signed-url',
                    UploadUrl: 'https://storage.acme.org/put',
                    Method: 'PUT',
                }),
                FinalizeUpload: vi.fn(),
            },
            HttpUploadFn: async (req) => {
                midController.abort();
                if (req.Signal?.aborted) {
                    const err = new Error('Upload aborted');
                    err.name = 'AbortError';
                    throw err;
                }
                return { Ok: true, Status: 200, BodyText: '' };
            },
        });

        const midRes = await midService.Upload({
            Attachment: makeAttachment({ size: 500 }),
            SizeBytes: 500,
            Signal: midController.signal,
            GetBytes: async () => new Uint8Array(500),
            OnProgress: (p) => progress.push(p),
        });
        expect(midRes).toMatchObject({ Ok: false, Reason: 'cancelled', Retryable: false });
        expect(progress.at(-1)?.Phase).toBe('cancelled');
    });

    it('recovers cleanly on retry after transient 503 failure', async () => {
        let attempts = 0;
        const service = new AttachmentUploadService({
            DefaultInlineThresholdBytes: 10,
            Transport: {
                RequestUploadSlot: async () => ({
                    Mode: 'proxy',
                    UploadUrl: 'https://api.acme.org/media/upload-stage',
                }),
                FinalizeUpload: async () => ({ FileId: 'file-after-retry' }),
            },
            AttachFileIdFn: async () => ({
                ok: true,
                attachmentId: 'att-retry',
                storedInline: false,
                fileId: 'file-after-retry',
            }),
            HttpUploadFn: async () => {
                attempts += 1;
                if (attempts === 1) {
                    return { Ok: false, Status: 503, BodyText: '' };
                }
                return { Ok: true, Status: 200, BodyText: JSON.stringify({ UploadToken: 'upt_ok' }) };
            },
        });

        const req = {
            Attachment: makeAttachment({ size: 2048 }),
            SizeBytes: 2048,
            ConversationDetailId: 'detail-r',
            GetBytes: async () => new Uint8Array(2048),
        };

        const first = await service.Upload(req);
        expect(first).toMatchObject({ Ok: false, Reason: 'network-error', Retryable: true });

        const second = await service.Upload(req);
        expect(second).toMatchObject({ Ok: true, Mode: 'proxy', FileId: 'file-after-retry' });
    });

    it('returns actionable error when file exceeds inline threshold and no transport is configured', async () => {
        const service = new AttachmentUploadService({ DefaultInlineThresholdBytes: 100 });
        const result = await service.Upload({
            Attachment: makeAttachment({ size: 200 }),
            SizeBytes: 200,
            ConversationDetailId: 'detail-1',
            GetBytes: async () => new Uint8Array(200),
        });
        expect(result).toMatchObject({ Ok: false, Reason: 'too-large', Retryable: false });
    });
});

describe('MjApiAttachmentUploadTransport', () => {
    it('uses CreateScopedAttachmentUploadToken and FinalizeScopedAttachmentUpload without doubling ApiBaseUrl (F-2, F-4)', async () => {
        expect(JoinAttachmentApiUrl('https://api.acme.org/subpath/', '/media/upload-stage')).toBe(
            'https://api.acme.org/subpath/media/upload-stage',
        );
        expect(JoinAttachmentApiUrl('https://api.acme.org/graphql', '/media/upload-stage')).toBe(
            'https://api.acme.org/graphql/media/upload-stage',
        );

        const executeGql = vi
            .fn()
            .mockResolvedValueOnce({
                CreateScopedAttachmentUploadToken: {
                    Success: true,
                    Token: 'signed-stage-ticket',
                    // Server already includes MJAPI_BASE_PATH (`/api`) — client must NOT double it!
                    Url: '/api/media/upload-stage',
                },
            })
            .mockResolvedValueOnce({
                FinalizeScopedAttachmentUpload: {
                    Success: true,
                    FileID: 'final-file-id',
                    AttachmentID: 'final-att-id',
                },
            });

        const transport = new MjApiAttachmentUploadTransport({
            ApiBaseUrl: 'https://host/api',
            ExecuteGql: executeGql,
        });

        const slot = await transport.RequestUploadSlot({
            FileName: 'q3 report.pdf',
            MimeType: 'application/pdf',
            SizeBytes: 2 * 1024 * 1024,
            ConversationDetailId: 'detail-1',
        });
        expect(slot.Mode).toBe('proxy');
        expect(slot.UploadUrl).toBe('https://host/api/media/upload-stage');
        expect(slot.Headers?.Authorization).toBe('Bearer signed-stage-ticket');
        expect(slot.Headers?.['x-file-name']).toBe('q3%20report.pdf');
        expect(executeGql.mock.calls[0][0]).toContain('CreateScopedAttachmentUploadToken');
        expect(executeGql.mock.calls[0][1]).toEqual({
            input: {
                FileName: 'q3 report.pdf',
                MimeType: 'application/pdf',
                SizeBytes: 2 * 1024 * 1024,
                ConversationDetailID: 'detail-1',
            },
        });

        const finalized = await transport.FinalizeUpload({
            Slot: slot,
            ResponseBody: JSON.stringify({ UploadToken: 'upt_abc' }),
            FileName: 'q3 report.pdf',
            MimeType: 'application/pdf',
            SizeBytes: 2 * 1024 * 1024,
            ConversationDetailId: 'detail-1',
        });
        expect(finalized).toEqual({
            FileId: 'final-file-id',
            AttachmentId: 'final-att-id',
            LinkId: undefined,
            AlreadyLinked: true,
        });
        expect(executeGql.mock.calls[1][0]).toContain('FinalizeScopedAttachmentUpload');
        expect(executeGql).toHaveBeenCalledTimes(2);
    });

    it('preserves public ApiBaseUrl prefix when behind a prefix-stripping proxy (F-4)', async () => {
        const executeGql = vi.fn().mockResolvedValueOnce({
            CreateScopedAttachmentUploadToken: {
                Success: true,
                Token: 'ticket-stripped-proxy',
                Url: '/media/upload-stage',
            },
        });
        const transport = new MjApiAttachmentUploadTransport({
            ApiBaseUrl: 'https://host/api',
            ExecuteGql: executeGql,
        });
        const slot = await transport.RequestUploadSlot({
            FileName: 'big.pdf',
            MimeType: 'application/pdf',
            SizeBytes: 1_500_000,
            ConversationDetailId: 'detail-2',
        });
        expect(slot.UploadUrl).toBe('https://host/api/media/upload-stage');
    });

    it('skips duplicate client-side linking when server already finalized and linked the attachment (F-2)', async () => {
        const attachFileIdFn = vi.fn();
        const linkRecordFn = vi.fn();
        const executeGql = vi
            .fn()
            .mockResolvedValueOnce({
                CreateScopedAttachmentUploadToken: {
                    Success: true,
                    Token: 'ticket-1',
                    Url: '/api/media/upload-stage',
                },
            })
            .mockResolvedValueOnce({
                FinalizeScopedAttachmentUpload: {
                    Success: true,
                    FileID: 'file-1',
                    AttachmentID: 'att-server-1',
                },
            });
        const service = new AttachmentUploadService({
            Transport: new MjApiAttachmentUploadTransport({
                ApiBaseUrl: 'https://host/api',
                ExecuteGql: executeGql,
            }),
            AttachFileIdFn: attachFileIdFn,
            LinkRecordFn: linkRecordFn,
            HttpUploadFn: async (req) => {
                expect(req.Url).toBe('https://host/api/media/upload-stage');
                req.OnByteProgress?.(req.Body.byteLength / 2, req.Body.byteLength);
                req.OnByteProgress?.(req.Body.byteLength, req.Body.byteLength);
                return { Ok: true, Status: 200, BodyText: JSON.stringify({ UploadToken: 'upt_1' }) };
            },
        });

        const twoMb = 2 * 1024 * 1024;
        const result = await service.Upload({
            Attachment: makeAttachment({ name: 'deck.pdf', mimeType: 'application/pdf', size: twoMb, kind: 'document' }),
            SizeBytes: twoMb,
            ConversationDetailId: 'detail-large',
            GetBytes: async () => new Uint8Array(twoMb),
        });
        expect(result).toEqual({
            Ok: true,
            Mode: 'proxy',
            AttachmentId: 'att-server-1',
            FileId: 'file-1',
            ProviderKey: undefined,
            SizeBytes: twoMb,
            MimeType: 'application/pdf',
        });
        expect(attachFileIdFn).not.toHaveBeenCalled();
        expect(linkRecordFn).not.toHaveBeenCalled();
    });

    it('routes a file > 1 MB through CreateMobileAttachmentUploadService with progress and cancel support (F-1)', async () => {
        const executeGql = vi
            .fn()
            .mockResolvedValueOnce({
                CreateScopedAttachmentUploadToken: {
                    Success: true,
                    Token: 'ticket-chat',
                    Url: '/api/media/upload-stage',
                },
            })
            .mockResolvedValueOnce({
                FinalizeScopedAttachmentUpload: {
                    Success: true,
                    FileID: 'chat-file-1',
                    AttachmentID: 'chat-att-1',
                },
            });
        const inlineSaveFn = vi.fn();
        const httpUploadFn = vi.fn(async (req) => {
            req.OnByteProgress?.(512 * 1024, req.Body.byteLength);
            req.OnByteProgress?.(req.Body.byteLength, req.Body.byteLength);
            return { Ok: true, Status: 200, BodyText: JSON.stringify({ UploadToken: 'upt_chat' }) };
        });

        const service = CreateMobileAttachmentUploadService({
            ApiBaseUrl: 'https://host/api',
            ExecuteGql: executeGql,
            HttpUploadFn: httpUploadFn,
            InlineSaveFn: inlineSaveFn,
        });

        const progressEvents: AttachmentUploadProgress[] = [];
        const fileSize = 1_500_000;
        const result = await service.Upload({
            Attachment: makeAttachment({ name: 'report.pdf', mimeType: 'application/pdf', size: fileSize, kind: 'document' }),
            SizeBytes: fileSize,
            ConversationDetailId: 'user-msg-1',
            GetBase64: async () => 'unused',
            GetBytes: async () => new Uint8Array(fileSize),
            OnProgress: (p) => progressEvents.push(p),
        });

        expect(inlineSaveFn).not.toHaveBeenCalled();
        expect(httpUploadFn).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ Ok: true, Mode: 'proxy', FileId: 'chat-file-1', AttachmentId: 'chat-att-1' });
        expect(IsActiveUploadPhase('uploading')).toBe(true);
        expect(IsActiveUploadPhase('completed')).toBe(false);
        expect(FormatUploadProgressLabel(progressEvents.find((p) => p.Phase === 'uploading' && p.Percent > 0)!)).toContain('%');
    });
});

describe('inline vs non-inline MIME policy and extension inference (F-15)', () => {
    it('allows small application/octet-stream and application/xml chat attachments inline', async () => {
        const inlineSave = vi.fn(async (_id: string, att: CapturedAttachment) => ({
            ok: true as const,
            attachmentId: `att-${att.name}`,
            storedInline: true,
        }));
        const service = new AttachmentUploadService({ InlineSaveFn: inlineSave });

        const octetRes = await service.Upload({
            Attachment: makeAttachment({ name: 'payload.bin', mimeType: 'application/octet-stream', size: 256 }),
            SizeBytes: 256,
            ConversationDetailId: 'detail-1',
            GetBase64: async () => 'Zm9v',
        });
        expect(octetRes).toMatchObject({ Ok: true, Mode: 'inline', MimeType: 'application/octet-stream' });

        const xmlRes = await service.Upload({
            Attachment: makeAttachment({ name: 'feed.xml', mimeType: 'application/xml', size: 512 }),
            SizeBytes: 512,
            ConversationDetailId: 'detail-1',
            GetBase64: async () => 'PHhtbC8+',
        });
        expect(xmlRes).toMatchObject({ Ok: true, Mode: 'inline', MimeType: 'application/xml' });
        expect(inlineSave).toHaveBeenCalledTimes(2);
    });

    it('infers MIME from filename for large generic octet-stream files and rejects large disallowed types', async () => {
        const transport: IAttachmentUploadTransport = {
            RequestUploadSlot: vi.fn(async (req) => ({
                Mode: 'proxy' as const,
                UploadUrl: 'https://api.acme.org/media/upload-stage',
                Method: 'POST' as const,
                Headers: { Authorization: 'Bearer tok', 'Content-Type': req.MimeType },
            })),
            FinalizeUpload: vi.fn(async () => ({ FileId: 'file-pdf-1', AttachmentId: 'att-1', AlreadyLinked: true })),
        };
        const httpUpload = vi.fn(async () => ({ Ok: true, Status: 200, BodyText: '{"UploadToken":"upt_1"}' }));
        const service = new AttachmentUploadService({
            Transport: transport,
            HttpUploadFn: httpUpload,
            DefaultInlineThresholdBytes: 100,
        });

        const inferredRes = await service.Upload({
            Attachment: makeAttachment({ name: 'quarterly.pdf', mimeType: 'application/octet-stream', size: 512 }),
            SizeBytes: 512,
            ConversationDetailId: 'detail-1',
            GetBytes: async () => new Uint8Array(512).fill(1),
        });
        expect(inferredRes).toMatchObject({ Ok: true, Mode: 'proxy', MimeType: 'application/pdf', FileId: 'file-pdf-1' });

        const disallowedRes = await service.Upload({
            Attachment: makeAttachment({ name: 'payload.exe', mimeType: 'application/x-msdownload', size: 512 }),
            SizeBytes: 512,
            ConversationDetailId: 'detail-1',
            GetBytes: async () => new Uint8Array(512).fill(1),
        });
        expect(disallowedRes).toMatchObject({ Ok: false, Reason: 'invalid-mime' });
    });
});

describe('ResolveAttachmentApiBaseUrl and dynamic transport base URL (F-10, F-14)', () => {
    it('prefers explicit EXPO_PUBLIC_MJ_API_BASE_URL verbatim when active equals default even on a different origin (F-20)', () => {
        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: 'https://api.acme.org/custom-api/',
                StampedDefaultServerUrl: 'https://api.acme.org',
                DefaultServerUrl: 'https://api.acme.org/graphql',
                ActiveGraphqlUrl: 'https://api.acme.org/graphql',
            }),
        ).toBe('https://api.acme.org/custom-api');

        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: 'https://files.acme.org/mj/',
                DefaultServerUrl: 'https://gql.acme.org/graphql',
                ActiveGraphqlUrl: 'https://gql.acme.org/graphql',
            }),
        ).toBe('https://files.acme.org/mj');
    });

    it('switches upload base URL to tenant B when runtime active server differs from build-time tenant A (F-14)', () => {
        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: 'https://tenant-a.acme.org/custom-api',
                StampedDefaultServerUrl: 'https://tenant-a.acme.org',
                DefaultServerUrl: 'https://tenant-a.acme.org/graphql',
                ActiveGraphqlUrl: 'https://tenant-b.acme.org/graphql',
            }),
        ).toBe('https://tenant-b.acme.org');

        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: 'https://shared.acme.org/tenant-a',
                DefaultServerUrl: 'https://shared.acme.org/tenant-a/graphql',
                ActiveGraphqlUrl: 'https://shared.acme.org/tenant-b/graphql',
            }),
        ).toBe('https://shared.acme.org/tenant-b');
    });

    it('normalizes stamped defaultServerUrl ending in /graphql so stage uploads post to /media/upload-stage (F-14)', () => {
        const baseUrl = ResolveAttachmentApiBaseUrl({
            ExplicitApiBaseUrl: '',
            StampedDefaultServerUrl: 'https://api.acme-assoc.org/graphql',
            ActiveGraphqlUrl: '',
        });
        expect(baseUrl).toBe('https://api.acme-assoc.org');
        const transport = new MjApiAttachmentUploadTransport({
            ApiBaseUrl: baseUrl,
            ExecuteGql: vi.fn(async () => ({})),
        });
        expect(transport.GetStageUrl()).toBe('https://api.acme-assoc.org/media/upload-stage');
    });

    it('falls back to active GraphQL origin or stamped brand defaultServerUrl when explicit base URL is unset', () => {
        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: '',
                StampedDefaultServerUrl: 'https://api.acme-assoc.org',
                ActiveGraphqlUrl: 'https://api.acme-assoc.org/graphql',
            }),
        ).toBe('https://api.acme-assoc.org');

        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: '',
                StampedDefaultServerUrl: '',
                ActiveGraphqlUrl: 'https://api.acme-assoc.org/mj-api/graphql',
            }),
        ).toBe('https://api.acme-assoc.org/mj-api');

        expect(
            ResolveAttachmentApiBaseUrl({
                ExplicitApiBaseUrl: '',
                StampedDefaultServerUrl: 'https://api.acme-assoc.org',
                ActiveGraphqlUrl: '',
            }),
        ).toBe('https://api.acme-assoc.org');
    });

    it('supports dynamic ApiBaseUrl getter in MjApiAttachmentUploadTransport for tenant switching', () => {
        let activeBase = 'https://tenant-a.acme.org';
        const transport = new MjApiAttachmentUploadTransport({
            ApiBaseUrl: () => activeBase,
            ExecuteGql: vi.fn(async () => ({})),
        });
        expect(transport.GetStageUrl()).toBe('https://tenant-a.acme.org/media/upload-stage');
        activeBase = 'https://tenant-b.acme.org/api';
        expect(transport.GetStageUrl()).toBe('https://tenant-b.acme.org/api/media/upload-stage');
    });
});

describe('DefaultBinaryHttpUpload fetch timeout classification (F-24)', () => {
    it('classifies a fetch fallback timeout as a retryable network-error instead of cancelled', async () => {
        const origXhr = globalThis.XMLHttpRequest;
        const origFetch = globalThis.fetch;
        try {
            // Force fetch fallback path (no XMLHttpRequest)
            Reflect.deleteProperty(globalThis, 'XMLHttpRequest');
            globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        const err = new Error('The operation was aborted.');
                        err.name = 'AbortError';
                        reject(err);
                    });
                })) as typeof fetch;

            const transport: IAttachmentUploadTransport = {
                RequestUploadSlot: vi.fn(async () => ({
                    Mode: 'proxy' as const,
                    UploadUrl: 'https://api.acme.org/media/upload-stage',
                    Method: 'POST' as const,
                    Headers: { Authorization: 'Bearer tok' },
                })),
                FinalizeUpload: vi.fn(),
            };
            const service = new AttachmentUploadService({
                Transport: transport,
                DefaultInlineThresholdBytes: 10,
                TimeoutMs: 25,
            });

            const result = await service.Upload({
                Attachment: makeAttachment({ name: 'big.pdf', mimeType: 'application/pdf', size: 128 }),
                SizeBytes: 128,
                ConversationDetailId: 'detail-1',
                GetBytes: async () => new Uint8Array(128).fill(1),
            });

            expect(result).toMatchObject({
                Ok: false,
                Reason: 'network-error',
                Retryable: true,
            });
            if (!result.Ok) {
                expect(result.Message).toContain('timed out');
            }
        } finally {
            if (origXhr !== undefined) {
                globalThis.XMLHttpRequest = origXhr;
            }
            globalThis.fetch = origFetch;
        }
    });
});
