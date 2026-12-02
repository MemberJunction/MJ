/**
 * Unit tests for teams-file-consent.ts — the upload of a file the user allowed in a Teams 1:1 chat.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { UploadFileToTeams } from '../teams/teams-file-consent.js';

const uploadInfo = {
    name: 'Actions.csv',
    uploadUrl: 'https://upload.example/session',
    contentUrl: 'https://contoso-my.sharepoint.com/Actions.csv',
    uniqueId: 'unique-1',
    fileType: 'csv',
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('UploadFileToTeams', () => {
    it('sends a file larger than one part in parts, each with its byte range', async () => {
        const upload = vi.fn(async () => new Response(null, { status: 202 }));
        vi.stubGlobal('fetch', upload);
        const data = new TextEncoder().encode('0123456789');

        await UploadFileToTeams(uploadInfo, data, 4);

        const parts = upload.mock.calls.map(([, init]: [string, RequestInit]) => ({
            range: (init.headers as Record<string, string>)['Content-Range'],
            body: new TextDecoder().decode(init.body as Uint8Array),
        }));
        expect(parts).toEqual([
            { range: 'bytes 0-3/10', body: '0123' },
            { range: 'bytes 4-7/10', body: '4567' },
            { range: 'bytes 8-9/10', body: '89' },
        ]);
    });

    it('returns the time OneDrive created the stored file', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ createdDateTime: '2026-12-02T04:09:14Z' }), { status: 200 })));

        expect(await UploadFileToTeams(uploadInfo, new Uint8Array([1, 2, 3]))).toEqual(new Date('2026-12-02T04:09:14Z'));
    });

    it('fails when the upload is refused', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('denied', { status: 401 })));

        await expect(UploadFileToTeams(uploadInfo, new Uint8Array([1, 2, 3]))).rejects.toThrow('HTTP 401');
    });
});
