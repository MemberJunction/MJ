/**
 * Unit tests for teams-file-consent.ts — the upload of a file the user allowed in a Teams 1:1 chat.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { UploadFileToTeams } from '../teams/teams-file-consent.js';

const uploadInfo = {
    name: 'Actions.csv',
    uploadUrl: 'https://contoso-my.sharepoint.com/personal/alice/_api/v2.0/drives/1/items/2/uploadSession',
    contentUrl: 'https://contoso-my.sharepoint.com/Actions.csv',
    uniqueId: 'unique-1',
    fileType: 'csv',
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('UploadFileToTeams', () => {
    it('sends a file larger than one part in parts, each with its byte range, redirect error, and timeout signal', async () => {
        const upload = vi.fn(async () => new Response(null, { status: 202 }));
        vi.stubGlobal('fetch', upload);
        const data = new TextEncoder().encode('0123456789');

        await UploadFileToTeams(uploadInfo, data, 4);

        const parts = upload.mock.calls.map(([, init]: [string, RequestInit]) => ({
            range: (init.headers as Record<string, string>)['Content-Range'],
            body: new TextDecoder().decode(init.body as Uint8Array),
            redirect: init.redirect,
            hasSignal: init.signal instanceof AbortSignal,
        }));
        expect(parts).toEqual([
            { range: 'bytes 0-3/10', body: '0123', redirect: 'error', hasSignal: true },
            { range: 'bytes 4-7/10', body: '4567', redirect: 'error', hasSignal: true },
            { range: 'bytes 8-9/10', body: '89', redirect: 'error', hasSignal: true },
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

    it('rejects foreign hosts, plain http, and spoofed host suffixes without calling fetch', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const badUrls = [
            'https://127.0.0.1/upload',
            'https://evil.example/upload',
            'http://contoso-my.sharepoint.com/upload',
            'https://sharepoint.com.evil.example/upload',
            'https://evilsharepoint.com/upload',
            'https://user:pass@contoso-my.sharepoint.com/upload',
            'https://contoso-my.sharepoint.com:8443/upload',
        ];
        for (const uploadUrl of badUrls) {
            await expect(UploadFileToTeams({ ...uploadInfo, uploadUrl }, new Uint8Array([1, 2, 3]))).rejects.toThrow(/upload URL/i);
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('allows SharePoint government cloud and OneDrive hosts', async () => {
        const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const validUrls = [
            'https://contoso-my.sharepoint.us/personal/u/upload',
            'https://contoso-my.sharepoint-mil.us/personal/u/upload',
            'https://api.onedrive.com/v1.0/drives/1/upload',
            'https://storage.live.com/items/1/upload',
        ];
        for (const uploadUrl of validUrls) {
            await UploadFileToTeams({ ...uploadInfo, uploadUrl }, new Uint8Array([1, 2, 3]));
        }
        expect(fetchMock).toHaveBeenCalledTimes(validUrls.length);
    });

    it('rejects when fetch blocks a redirect under redirect: error', async () => {
        const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
            expect(init?.redirect).toBe('error');
            throw new TypeError('unexpected redirect');
        });
        vi.stubGlobal('fetch', fetchMock);

        await expect(UploadFileToTeams(uploadInfo, new Uint8Array([1, 2, 3]))).rejects.toThrow('unexpected redirect');
    });
});
