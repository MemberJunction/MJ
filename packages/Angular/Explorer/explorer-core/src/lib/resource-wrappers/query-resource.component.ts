import { Component, OnInit } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { CompositeKey, Metadata } from '@memberjunction/core';
@RegisterClass(BaseResourceComponent, 'QueryResource')
@Component({
  standalone: false,
    selector: 'mj-query-resource',
    template: `<mj-single-query [Provider]="Provider" [QueryId]="Data.ResourceRecordID" (LoadComplete)="NotifyLoadComplete()" (LoadStarted)="NotifyLoadStarted()"></mj-single-query>`
})
export class QueryResource extends BaseResourceComponent implements OnInit {
    ngOnInit(): void {
        super.ngOnInit();
    }
    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        const md = this.ProviderToUse;
        let compositeKey: CompositeKey = CompositeKey.FromID(data.ResourceRecordID); // first-pk-ok: ResourceRecordID of a Queries resource — core entity keyed by ID
        const name = await md.GetEntityRecordName('Queries', compositeKey);
        return `${name ? name : 'Query ID: ' + data.ResourceRecordID}`;
    }
    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return '';
    }
}
