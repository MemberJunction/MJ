/**
 * Tests for arbitrary git ref support (`ValidateGitHubRef`, `FetchManifestAtRef`,
 * `DownloadMigrationsAtRef`) in the GitHub client.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const mocks = vi.hoisted(() => ({
    ctor: vi.fn(),
    getContent: vi.fn(),
    getBranch: vi.fn(),
    getCommit: vi.fn(),
    getRef: vi.fn(),
    getBlob: vi.fn(),
    get: vi.fn(),
    listTags: vi.fn(),
    listReleases: vi.fn(),
}));

vi.mock('@octokit/rest', () => ({
    Octokit: class {
        repos = {
            getContent: mocks.getContent,
            getBranch: mocks.getBranch,
            getCommit: mocks.getCommit,
            get: mocks.get,
            listTags: mocks.listTags,
            listReleases: mocks.listReleases,
        };
        git = { getRef: mocks.getRef, getBlob: mocks.getBlob };
        hook = { wrap: () => undefined };
        constructor(opts: { auth?: string; userAgent?: string }) {
            mocks.ctor(opts);
        }
    },
}));

import {
    ValidateGitHubRef,
    FetchManifestAtRef,
    DownloadMigrationsAtRef,
    GitHubAccessError,
    ClearGitHubTagCache,
} from '../github/github-client.js';

function fileResponse(text: string) {
    return {
        data: {
            type: 'file',
            content: Buffer.from(text, 'utf-8').toString('base64'),
            encoding: 'base64',
            sha: 'deadbeef',
        },
    };
}

let tempDir: string;

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    ClearGitHubTagCache();
    tempDir = mkdtempSync(join(tmpdir(), 'mj-gh-ref-test-'));
});

afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
});

describe('ValidateGitHubRef', () => {
    it('validates an existing branch via repos.getBranch and returns its commit SHA', async () => {
        mocks.getBranch.mockResolvedValueOnce({ data: { commit: { sha: 'abc1234567890' } } });

        const result = await ValidateGitHubRef('https://github.com/MemberJunction/more-cheese', 'next', {});

        expect(result).toEqual({ Exists: true, CommitSha: 'abc1234567890' });
        expect(mocks.getBranch).toHaveBeenCalledWith({
            owner: 'MemberJunction',
            repo: 'more-cheese',
            branch: 'next',
        });
        expect(mocks.get).not.toHaveBeenCalled();
    });

    it('falls through to tags/<ref> when branch returns 404 on a readable repo', async () => {
        mocks.getBranch.mockRejectedValueOnce({ status: 404 });
        mocks.get.mockResolvedValueOnce({ data: { private: false } });
        mocks.getRef.mockResolvedValueOnce({ data: { object: { sha: 'tagsha999' } } });

        const result = await ValidateGitHubRef('https://github.com/Acme/App', 'v1.2.0', {});

        expect(result).toEqual({ Exists: true, CommitSha: 'tagsha999' });
        expect(mocks.getRef).toHaveBeenCalledWith({ owner: 'Acme', repo: 'App', ref: 'tags/v1.2.0' });
    });

    it('falls through to repos.getCommit for a commit SHA ref when branch and tag 404', async () => {
        mocks.getBranch.mockRejectedValueOnce({ status: 404 });
        mocks.get.mockResolvedValueOnce({ data: { private: false } });
        mocks.getRef.mockRejectedValueOnce({ status: 404 });
        mocks.getCommit.mockResolvedValueOnce({ data: { sha: '1234567890abcdef1234567890abcdef12345678' } });

        const result = await ValidateGitHubRef('https://github.com/Acme/App', '1234567', {});

        expect(result).toEqual({ Exists: true, CommitSha: '1234567890abcdef1234567890abcdef12345678' });
        expect(mocks.getCommit).toHaveBeenCalledWith({ owner: 'Acme', repo: 'App', ref: '1234567' });
    });

    it('returns Exists: false with RepoReadable: true when the repo is readable but lacks the ref', async () => {
        mocks.getBranch.mockRejectedValueOnce({ status: 404 });
        mocks.get.mockResolvedValueOnce({ data: { private: false } });
        mocks.getRef.mockRejectedValueOnce({ status: 404 });

        const result = await ValidateGitHubRef('https://github.com/ThirdParty/App', 'next', {});

        expect(result.Exists).toBe(false);
        expect(result.RepoReadable).toBe(true);
        expect(result.ErrorMessage).toContain("Git ref 'next' not found");
        expect(result.ErrorMessage).toContain('ThirdParty/App');
    });

    it('returns Exists: false with RepoReadable: false when the repo is private/unreadable', async () => {
        mocks.getBranch.mockRejectedValueOnce({ status: 404 });
        mocks.get.mockRejectedValueOnce({ status: 404 });

        const result = await ValidateGitHubRef('https://github.com/PrivateOrg/Secret', 'next', {});

        expect(result.Exists).toBe(false);
        expect(result.RepoReadable).toBe(false);
        expect(result.ErrorMessage).toContain('Cannot read PrivateOrg/Secret');
        expect(mocks.getRef).not.toHaveBeenCalled();
    });

    it('throws GitHubAccessError on 403/429 rate-limit instead of reporting missing ref', async () => {
        mocks.getBranch.mockRejectedValueOnce({ status: 403, message: 'API rate limit exceeded' });

        await expect(
            ValidateGitHubRef('https://github.com/MemberJunction/more-cheese', 'next', {})
        ).rejects.toBeInstanceOf(GitHubAccessError);
    });

    it('rejects empty or whitespace-containing refs without making API calls', async () => {
        const empty = await ValidateGitHubRef('https://github.com/Acme/App', '   ', {});
        expect(empty.Exists).toBe(false);
        expect(mocks.getBranch).not.toHaveBeenCalled();

        const spaced = await ValidateGitHubRef('https://github.com/Acme/App', 'bad ref', {});
        expect(spaced.Exists).toBe(false);
        expect(mocks.getBranch).not.toHaveBeenCalled();
    });
});

describe('FetchManifestAtRef', () => {
    it('fetches mj-app.json at the exact raw ref without applying v-prefix or tag lookups', async () => {
        mocks.getContent.mockResolvedValueOnce(fileResponse('{"name":"more-cheese","version":"6.3.0-edge.2"}'));

        const result = await FetchManifestAtRef('https://github.com/MemberJunction/more-cheese', 'next', {});

        expect(result.Success).toBe(true);
        expect(result.ManifestJSON).toContain('more-cheese');
        expect(mocks.getContent).toHaveBeenCalledWith({
            owner: 'MemberJunction',
            repo: 'more-cheese',
            path: 'mj-app.json',
            ref: 'next',
        });
        expect(mocks.listTags).not.toHaveBeenCalled();
    });

    it('composes subpath for multi-app repositories', async () => {
        mocks.getContent.mockResolvedValueOnce(fileResponse('{"name":"hubspot"}'));

        const result = await FetchManifestAtRef(
            'https://github.com/MemberJunction/Integrations/CRM/HubSpot',
            'feat/branch-support',
            {},
        );

        expect(result.Success).toBe(true);
        expect(mocks.getContent).toHaveBeenCalledWith({
            owner: 'MemberJunction',
            repo: 'Integrations',
            path: 'CRM/HubSpot/mj-app.json',
            ref: 'feat/branch-support',
        });
    });
});

describe('DownloadMigrationsAtRef', () => {
    it('downloads .sql files using the exact raw ref without tag prefixing', async () => {
        mocks.getContent
            .mockResolvedValueOnce({
                data: [{ name: 'V1__init.sql', path: 'migrations/V1__init.sql', type: 'file', sha: 'sha1' }],
            })
            .mockResolvedValueOnce(fileResponse('CREATE TABLE cheese.Wheel (ID INT);'));

        const result = await DownloadMigrationsAtRef(
            'https://github.com/MemberJunction/more-cheese',
            'next',
            'migrations',
            tempDir,
            {},
        );

        expect(result.Success).toBe(true);
        expect(result.Files).toEqual(['V1__init.sql']);
        expect(readFileSync(join(tempDir, 'V1__init.sql'), 'utf-8')).toBe('CREATE TABLE cheese.Wheel (ID INT);');
        expect(mocks.getContent).toHaveBeenNthCalledWith(1, {
            owner: 'MemberJunction',
            repo: 'more-cheese',
            path: 'migrations',
            ref: 'next',
        });
        expect(mocks.listTags).not.toHaveBeenCalled();
    });
});
