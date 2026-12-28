import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the attachment capture service. The three Expo capture modules
 * (`expo-image-picker`, `expo-document-picker`, `expo-file-system`) and the MJ
 * object model (`@memberjunction/core`) are mocked; the mutable `state` drives
 * permission, picker, and persistence outcomes so we can assert the mapping to
 * {@link CapturedAttachment} plus the graceful-degradation paths a simulator
 * hits (permission denied, user cancel, no camera hardware).
 */
type PickerResult = { canceled: boolean; assets: unknown[] | null };

const state = vi.hoisted(() => ({
    libraryPerm: { granted: true, canAskAgain: true } as { granted: boolean; canAskAgain?: boolean },
    cameraPerm: { granted: true, canAskAgain: true } as { granted: boolean; canAskAgain?: boolean },
    requestResult: { granted: true } as { granted: boolean; canAskAgain?: boolean },
    imageResult: { canceled: false, assets: [{ uri: 'file:///lib/IMG.jpg', fileName: 'IMG.jpg', mimeType: 'image/jpeg', fileSize: 2048 }] } as PickerResult,
    cameraThrows: false,
    docResult: { canceled: false, assets: [{ uri: 'file:///docs/report.pdf', name: 'report.pdf', mimeType: 'application/pdf', size: 4096 }] } as PickerResult,
    base64: 'Zm9vYmFy',
    base64Throws: false,
    fileSize: undefined as number | undefined,
    bytesData: null as Uint8Array | null,
    bytesThrows: false,
    bytesReadCount: 0,
    base64ReadCount: 0,
    lastAttachCall: null as unknown[] | null,
    attachResult: { ok: true, attachmentId: 'ca-1', storedInline: true } as Record<string, unknown>,
}));

vi.mock('@/data/services/attachment-storage', async () => {
    const actual = await vi.importActual<typeof import('@/data/services/attachment-storage')>('@/data/services/attachment-storage');
    return {
        ...actual,
        AttachCapturedFileToMessage: (...args: unknown[]) => {
            state.lastAttachCall = args;
            return Promise.resolve(state.attachResult);
        },
    };
});

vi.mock('expo-image-picker', () => ({
    getMediaLibraryPermissionsAsync: () => Promise.resolve(state.libraryPerm),
    requestMediaLibraryPermissionsAsync: () => Promise.resolve(state.requestResult),
    getCameraPermissionsAsync: () => Promise.resolve(state.cameraPerm),
    requestCameraPermissionsAsync: () => Promise.resolve(state.requestResult),
    launchImageLibraryAsync: () => Promise.resolve(state.imageResult),
    launchCameraAsync: () =>
        state.cameraThrows ? Promise.reject(new Error('no camera on simulator')) : Promise.resolve(state.imageResult),
}));

vi.mock('expo-document-picker', () => ({
    getDocumentAsync: () => Promise.resolve(state.docResult),
}));

vi.mock('expo-file-system', () => ({
    File: class {
        constructor(private uri: string) {}
        get size(): number | undefined {
            return state.fileSize;
        }
        bytes(): Promise<Uint8Array> {
            state.bytesReadCount += 1;
            if (state.bytesThrows) {
                return Promise.reject(new Error('bytes unreadable'));
            }
            if (state.bytesData) {
                return Promise.resolve(state.bytesData);
            }
            return Promise.reject(new Error('no bytes configured'));
        }
        base64(): Promise<string> {
            state.base64ReadCount += 1;
            return state.base64Throws ? Promise.reject(new Error('unreadable')) : Promise.resolve(state.base64);
        }
    },
}));



import {
    AttachmentUploadService,
    CapturePhoto,
    ComposeMessageWithAttachment,
    DescribeAttachment,
    AttachCapturedFile,
    PickDocument,
    PickImageFromLibrary,
    ReadAttachmentBase64,
    type CapturedAttachment,
} from '@/data/services/attachments';

beforeEach(() => {
    state.libraryPerm = { granted: true, canAskAgain: true };
    state.cameraPerm = { granted: true, canAskAgain: true };
    state.requestResult = { granted: true };
    state.imageResult = { canceled: false, assets: [{ uri: 'file:///lib/IMG.jpg', fileName: 'IMG.jpg', mimeType: 'image/jpeg', fileSize: 2048 }] };
    state.cameraThrows = false;
    state.docResult = { canceled: false, assets: [{ uri: 'file:///docs/report.pdf', name: 'report.pdf', mimeType: 'application/pdf', size: 4096 }] };
    state.base64 = 'Zm9vYmFy';
    state.base64Throws = false;
    state.fileSize = undefined;
    state.bytesData = null;
    state.bytesThrows = false;
    state.bytesReadCount = 0;
    state.base64ReadCount = 0;
    state.lastAttachCall = null;
    state.attachResult = { ok: true, attachmentId: 'ca-1', storedInline: true };
});

describe('PickImageFromLibrary', () => {
    it('maps a picked asset to a CapturedAttachment', async () => {
        const att = await PickImageFromLibrary();
        expect(att).toEqual<CapturedAttachment>({
            uri: 'file:///lib/IMG.jpg',
            name: 'IMG.jpg',
            mimeType: 'image/jpeg',
            size: 2048,
            kind: 'image',
        });
    });

    it('returns null (no throw) when the user cancels', async () => {
        state.imageResult = { canceled: true, assets: null };
        expect(await PickImageFromLibrary()).toBeNull();
    });

    it('returns null when library permission is permanently denied (no re-prompt)', async () => {
        state.libraryPerm = { granted: false, canAskAgain: false };
        expect(await PickImageFromLibrary()).toBeNull();
    });

    it('prompts and honors the request when the permission is askable', async () => {
        state.libraryPerm = { granted: false, canAskAgain: true };
        state.requestResult = { granted: true };
        const att = await PickImageFromLibrary();
        expect(att?.name).toBe('IMG.jpg');
    });

    it('falls back to a derived name + default mime when the asset omits them', async () => {
        state.imageResult = { canceled: false, assets: [{ uri: 'file:///lib/snap.png' }] };
        const att = await PickImageFromLibrary();
        expect(att).toMatchObject({ name: 'snap.png', mimeType: 'image/jpeg', kind: 'image' });
    });
});

describe('CapturePhoto', () => {
    it('maps a captured photo to a CapturedAttachment', async () => {
        const att = await CapturePhoto();
        expect(att).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' });
    });

    it('returns null when camera permission is denied', async () => {
        state.cameraPerm = { granted: false, canAskAgain: false };
        expect(await CapturePhoto()).toBeNull();
    });

    it('degrades gracefully (null, no throw) when there is no camera (simulator)', async () => {
        state.cameraThrows = true;
        expect(await CapturePhoto()).toBeNull();
    });
});

describe('PickDocument', () => {
    it('maps a picked document to a CapturedAttachment', async () => {
        const att = await PickDocument();
        expect(att).toEqual<CapturedAttachment>({
            uri: 'file:///docs/report.pdf',
            name: 'report.pdf',
            mimeType: 'application/pdf',
            size: 4096,
            kind: 'document',
        });
    });

    it('returns null when the user cancels', async () => {
        state.docResult = { canceled: true, assets: null };
        expect(await PickDocument()).toBeNull();
    });

    it('falls back to octet-stream when mimeType is missing', async () => {
        state.docResult = { canceled: false, assets: [{ uri: 'file:///docs/data.bin', name: 'data.bin' }] };
        const att = await PickDocument();
        expect(att?.mimeType).toBe('application/octet-stream');
    });
});

describe('ReadAttachmentBase64', () => {
    const att: CapturedAttachment = { uri: 'file:///lib/IMG.jpg', name: 'IMG.jpg', mimeType: 'image/jpeg', kind: 'image' };

    it('returns the base64 contents', async () => {
        expect(await ReadAttachmentBase64(att)).toBe('Zm9vYmFy');
    });

    it('returns null (no throw) when the file cannot be read', async () => {
        state.base64Throws = true;
        expect(await ReadAttachmentBase64(att)).toBeNull();
    });
});

describe('DescribeAttachment / ComposeMessageWithAttachment', () => {
    const image: CapturedAttachment = { uri: 'u', name: 'IMG.jpg', mimeType: 'image/jpeg', size: 2048, kind: 'image' };
    const doc: CapturedAttachment = { uri: 'u', name: 'report.pdf', mimeType: 'application/pdf', kind: 'document' };

    it('describes an image with a formatted size', () => {
        expect(DescribeAttachment(image)).toBe('[Attached image: IMG.jpg (image/jpeg, 2 KB)]');
    });

    it('describes a document without a size when unknown', () => {
        expect(DescribeAttachment(doc)).toBe('[Attached file: report.pdf (application/pdf)]');
    });

    it('returns trimmed text unchanged when there is no attachment', () => {
        expect(ComposeMessageWithAttachment('  hi  ', null)).toBe('hi');
    });

    it('appends the note under the text when both are present', () => {
        expect(ComposeMessageWithAttachment('look', image)).toBe('look\n\n[Attached image: IMG.jpg (image/jpeg, 2 KB)]');
    });

    it('uses only the note when the text is empty', () => {
        expect(ComposeMessageWithAttachment('', doc)).toBe('[Attached file: report.pdf (application/pdf)]');
    });
});

describe('AttachCapturedFile', () => {
    const att: CapturedAttachment = { uri: 'file:///x.png', name: 'x.png', mimeType: 'image/png', size: 68, kind: 'image' };

    it('reads the bytes on-device, then delegates the storage decision to MJ', async () => {
        const result = await AttachCapturedFile(att, 'detail-1');
        expect(result).toEqual({ ok: true, attachmentId: 'ca-1', storedInline: true });
        // The device reads; the Expo-free storage module decides and persists.
        expect(state.lastAttachCall?.[0]).toBe('detail-1');
        expect(state.lastAttachCall?.[2]).toBe('Zm9vYmFy');
    });

    it('fails with an actionable reason when the file cannot be read', async () => {
        state.base64Throws = true;
        const result = await AttachCapturedFile(att, 'detail-1');
        expect(result).toMatchObject({ ok: false, reason: 'invalid' });
        // Nothing should reach storage when there are no bytes to store.
        expect(state.lastAttachCall).toBeNull();
    });

    it('passes a storage refusal straight through to the caller', async () => {
        state.attachResult = { ok: false, reason: 'too-large', message: 'too big' };
        const result = await AttachCapturedFile(att, 'detail-1');
        expect(result).toMatchObject({ ok: false, reason: 'too-large' });
    });

    it('derives missing size from expo File.size when UploadService is supplied (F-8)', async () => {
        state.fileSize = 512;
        const inlineSave = vi.fn(
            async (_detailId: string, _att: CapturedAttachment, _base64: string) => ({
                ok: true as const,
                attachmentId: 'att-size-1',
                storedInline: true,
            }),
        );
        const service = new AttachmentUploadService({ InlineSaveFn: inlineSave });
        const noSizeAtt: CapturedAttachment = {
            uri: 'file:///docs/note.rtf',
            name: 'note.rtf',
            mimeType: 'application/rtf',
            size: undefined,
            kind: 'document',
        };

        const result = await AttachCapturedFile(noSizeAtt, 'detail-1', undefined, { UploadService: service });
        expect(result).toEqual({ ok: true, attachmentId: 'att-size-1', storedInline: true });
        expect(inlineSave).toHaveBeenCalledTimes(1);
        expect(inlineSave.mock.calls[0]?.[1].size).toBe(512);
    });

    it('derives missing size from base64 bytes when File.size and bytes() are unavailable without double-reading (F-8)', async () => {
        state.fileSize = undefined;
        state.bytesThrows = true;
        state.base64 = 'Zm9vYmFy'; // 6 bytes ("foobar")
        const inlineSave = vi.fn(
            async (_detailId: string, _att: CapturedAttachment, _base64: string) => ({
                ok: true as const,
                attachmentId: 'att-b64-1',
                storedInline: true,
            }),
        );
        const service = new AttachmentUploadService({ InlineSaveFn: inlineSave });
        const noSizeAtt: CapturedAttachment = {
            uri: 'file:///docs/archive.zip',
            name: 'archive.zip',
            mimeType: 'application/zip',
            size: undefined,
            kind: 'document',
        };

        const result = await AttachCapturedFile(noSizeAtt, 'detail-1', undefined, { UploadService: service });
        expect(result).toEqual({ ok: true, attachmentId: 'att-b64-1', storedInline: true });
        expect(inlineSave.mock.calls[0]?.[1].size).toBe(6);
        expect(state.base64ReadCount).toBe(1);
    });

    it('returns invalid when size is omitted and file cannot be read (F-8)', async () => {
        state.fileSize = undefined;
        state.bytesThrows = true;
        state.base64Throws = true;
        const service = new AttachmentUploadService();
        const noSizeAtt: CapturedAttachment = {
            uri: 'file:///missing.pdf',
            name: 'missing.pdf',
            mimeType: 'application/pdf',
            size: undefined,
            kind: 'document',
        };

        const result = await AttachCapturedFile(noSizeAtt, 'detail-1', undefined, { UploadService: service });
        expect(result).toMatchObject({ ok: false, reason: 'invalid' });
    });
});
