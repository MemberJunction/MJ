import { CommonModule } from '@angular/common';
import { describe, expect, it } from 'vitest';
import { CompositeKey, EntityInfo, KeyValuePair, type IMetadataProvider } from '@memberjunction/core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MjRecordLinkComponent } from './record-link.component';
import { MjRecordLinkDirective } from './record-link.directive';

interface Lookup {
    ID: string;
    Resolve(name: string): void;
    Reject(error: Error): void;
}

describe('MjRecordLinkComponent: the record name', () => {
    it.each<[string, (earlier: Lookup) => void]>([
        ['fails', (earlier) => earlier.Reject(new Error('late'))],
        ['answers', (earlier) => earlier.Resolve('Old name')],
    ])('keeps the later answer when an earlier lookup of the same record %s after it', async (_what, finishEarlier) => {
        const lookups: Lookup[] = [];
        const entity = new EntityInfo({
            ID: 'e-org', Name: 'Organizations',
            EntityFields: [{ ID: 'f-id', Name: 'ID', Sequence: 1, IsPrimaryKey: true }, { ID: 'f-name', Name: 'Name', Sequence: 2, IsNameField: true }],
        });
        const provider: Partial<IMetadataProvider> = {
            Entities: [entity],
            EntityByName: () => entity,
            GetEntityRecordName: (_entity: string, key: CompositeKey) =>
                new Promise<string>((Resolve, Reject) => lookups.push({ ID: String(key.GetValueByIndex(0)), Resolve, Reject })),
        };
        const fixture = renderComponentFixture(MjRecordLinkComponent, {
            declarations: [MjRecordLinkComponent, MjRecordLinkDirective],
            imports: [CommonModule],
            inputs: { EntityName: 'Organizations', PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'a')]), Provider: provider as IMetadataProvider },
        });
        for (const id of ['b', 'a']) {
            fixture.componentRef.setInput('PrimaryKey', new CompositeKey([new KeyValuePair('ID', id)]));
            fixture.detectChanges();
        }
        expect(lookups.map((l) => l.ID)).toEqual(['a', 'b', 'a']);

        lookups[2].Resolve('Acme');
        await new Promise((resolve) => setTimeout(resolve, 0));
        finishEarlier(lookups[0]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        fixture.detectChanges();

        const text = (fixture.nativeElement as HTMLElement).textContent;
        expect(text).toContain('Acme');
        expect(text).not.toContain('Old name');
        expect(text).not.toContain('Retry');
    });
});
