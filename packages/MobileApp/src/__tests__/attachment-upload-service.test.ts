import { describe, expect, it, vi } from 'vitest';
import { CompositeKey } from '@memberjunction/core';
import type { CapturedAttachment } from '@/data/services/attachment-meta';
import {
    AttachmentUploadService,
    ClassifyUploadHttpFailure,
    DEFAULT_MAX_ATTACHMENT_BYTES,
    IsMimeTypeAllowed,
    JoinAttachmentApiUrl,
    MjApiAttachmentUploadTransport,
    NormalizeMimeType,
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
    it('joins explicit ApiBaseUrl cleanly without stripping /graphql and completes stage+finalize flow', async () => {
        expect(JoinAttachmentApiUrl('https://api.acme.org/subpath/', '/media/upload-stage')).toBe(
            'https://api.acme.org/subpath/media/upload-stage',
        );
        expect(JoinAttachmentApiUrl('https://api.acme.org/graphql', '/media/upload-stage')).toBe(
            'https://api.acme.org/graphql/media/upload-stage',
        );

        const executeGql = vi
            .fn()
            .mockResolvedValueOnce({
                CreateUploadStageToken: {
                    Success: true,
                    Token: 'signed-stage-ticket',
                    Url: '/media/upload-stage',
                },
            })
            .mockResolvedValueOnce({
                UploadStorageFile: {
                    Success: true,
                    FileID: 'final-file-id',
                },
            });

        const transport = new MjApiAttachmentUploadTransport({
            ApiBaseUrl: 'https://api.acme.org/mj',
            ExecuteGql: executeGql,
            StorageAccountId: 'acct-1',
        });

        const slot = await transport.RequestUploadSlot({
            FileName: 'q3 report.pdf',
            MimeType: 'application/pdf',
            SizeBytes: 4096,
        });
        expect(slot.Mode).toBe('proxy');
        expect(slot.UploadUrl).toBe('https://api.acme.org/mj/media/upload-stage');
        expect(slot.Headers?.Authorization).toBe('Bearer signed-stage-ticket');
        expect(slot.Headers?.['x-file-name']).toBe('q3%20report.pdf');

        const finalized = await transport.FinalizeUpload({
            Slot: slot,
            ResponseBody: JSON.stringify({ UploadToken: 'upt_abc' }),
            FileName: 'q3 report.pdf',
            MimeType: 'application/pdf',
            SizeBytes: 4096,
        });
        expect(finalized).toEqual({ FileId: 'final-file-id' });
        expect(executeGql).toHaveBeenCalledTimes(2);
    });
});
