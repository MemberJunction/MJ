import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactGraphIndexer } from '../ArtifactGraphIndexer.js';

describe('ArtifactGraphIndexer managed Record Digest no-index exclusion', () => {
    const mockUser = { ID: 'u-sys', Email: 'sys@example.com' } as UserInfo;
    const digestDocEntityID = '11111111-1111-4111-8111-111111111111';
    const mockProvider = {
        EntityByName: vi.fn((name: string) =>
            name === 'MJ: Record Digest Documents' ? { ID: digestDocEntityID, Name: name } : undefined,
        ),
    } as unknown as IMetadataProvider;

    it('excludes artifacts with Visibility = System Only', async () => {
        const res = await ArtifactGraphIndexer.Instance.IsNoIndexManagedArtifact(
            { ID: 'a-1', Visibility: 'System Only', DelegateEntityID: null, DelegateEntity: null },
            mockProvider,
            mockUser,
        );
        expect(res).toBe(true);
    });

    it('excludes artifacts delegated to MJ: Record Digest Documents by DelegateEntity name or ID', async () => {
        expect(
            await ArtifactGraphIndexer.Instance.IsNoIndexManagedArtifact(
                { ID: 'a-2', Visibility: 'Always', DelegateEntityID: null, DelegateEntity: 'MJ: Record Digest Documents' },
                mockProvider,
                mockUser,
            ),
        ).toBe(true);

        expect(
            await ArtifactGraphIndexer.Instance.IsNoIndexManagedArtifact(
                { ID: 'a-3', Visibility: 'Always', DelegateEntityID: digestDocEntityID.toUpperCase(), DelegateEntity: null },
                mockProvider,
                mockUser,
            ),
        ).toBe(true);
    });
});
