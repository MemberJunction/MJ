import { describe, it, expect, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { EntityMetadataEdgeProvider } from '../../../graph/providers/EntityMetadataEdgeProvider';
import { FakeGraphProvider, IDS } from '../graphTestFixtures';
import { Ctx } from './providerTestContext';

class IndexTrackingFakeProvider extends FakeGraphProvider {
    public EnsureIndexesSpy = vi.fn<(_user?: UserInfo) => Promise<void>>().mockResolvedValue(undefined);

    public async EnsureEntityIndexesLoaded(contextUser?: UserInfo): Promise<void> {
        await this.EnsureIndexesSpy(contextUser);
    }
}

describe('EntityMetadataEdgeProvider', () => {
    it('emits Is A and References edges for a frontier entity from metadata alone', async () => {
        const provider = new FakeGraphProvider();
        const edges = await new EntityMetadataEdgeProvider().GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: IDS.Invoices }], Direction: 'Out' },
            Ctx(provider, { Include: ['IsA', 'References', 'FieldOf'] as Array<'IsA' | 'References' | 'FieldOf'> }),
        );
        expect(edges.map((e) => e.TypeName)).toEqual(expect.arrayContaining(['Is A', 'References']));
        expect(edges.every((e) => e.Source.RecordID === IDS.Invoices)).toBe(true);
        expect(provider.ReadLog).toHaveLength(0);
    });

    it('never enumerates the whole schema: an empty frontier yields no edges', async () => {
        const provider = new FakeGraphProvider();
        expect(await new EntityMetadataEdgeProvider().GetEdges({ Nodes: [], Direction: 'Both' }, Ctx(provider, {}))).toEqual([]);
    });

    it('skips EnsureEntityIndexesLoaded when EdgeTypes excludes References, and loads indexes when References is requested', async () => {
        const provider = new IndexTrackingFakeProvider();
        await new EntityMetadataEdgeProvider().GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: IDS.Invoices }], Direction: 'Both', EdgeTypes: ['Describes', 'Subsets', 'Reads', 'Measures'] },
            Ctx(provider, { Include: ['IsA', 'References', 'FieldOf'] }),
        );
        expect(provider.EnsureIndexesSpy).not.toHaveBeenCalled();

        await new EntityMetadataEdgeProvider().GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: IDS.Invoices }], Direction: 'Out', EdgeTypes: ['References'] },
            Ctx(provider, { Include: ['IsA', 'References', 'FieldOf'] }),
        );
        expect(provider.EnsureIndexesSpy).toHaveBeenCalledTimes(1);
    });
});
