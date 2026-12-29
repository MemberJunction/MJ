import { Component } from '@angular/core';
import { MJQueryEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Queries') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjquery-form',
    templateUrl: './mjquery.form.component.html'
})
export class MJQueryFormComponent extends BaseFormComponent {
    public record!: MJQueryEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'queryDefinition', sectionName: 'Query Definition', isExpanded: true },
            { sectionKey: 'performanceQuality', sectionName: 'Performance & Quality', isExpanded: true },
            { sectionKey: 'cachingExecutionSettings', sectionName: 'Caching & Execution Settings', isExpanded: true },
            { sectionKey: 'aIEmbeddings', sectionName: 'AI & Embeddings', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJDataContextItems', sectionName: 'Data Context Items', isExpanded: false },
            { sectionKey: 'mJQueryFields', sectionName: 'Query Fields', isExpanded: false },
            { sectionKey: 'mJQueryPermissions', sectionName: 'Query Permissions', isExpanded: false },
            { sectionKey: 'mJQueryDependenciesDependsOnQueryID', sectionName: 'Query Dependencies (Depends On Query)', isExpanded: false },
            { sectionKey: 'mJQueryParameters', sectionName: 'Query Parameters', isExpanded: false },
            { sectionKey: 'mJQueryDependenciesQueryID', sectionName: 'Query Dependencies (Query)', isExpanded: false },
            { sectionKey: 'mJQueryEntities', sectionName: 'Query Entities', isExpanded: false },
            { sectionKey: 'mJQuerySQLs', sectionName: 'Query SQLs', isExpanded: false },
            { sectionKey: 'mJMaterializedResultQueries', sectionName: 'Materialized Result Queries', isExpanded: false },
            { sectionKey: 'mJLists', sectionName: 'Lists', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggers', sectionName: 'Graph Metric Triggers', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggerEvents', sectionName: 'Graph Metric Trigger Events', isExpanded: false }
        ]);
    }
}

