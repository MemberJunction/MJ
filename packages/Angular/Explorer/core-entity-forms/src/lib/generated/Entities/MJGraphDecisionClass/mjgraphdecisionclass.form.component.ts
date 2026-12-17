import { Component } from '@angular/core';
import { MJGraphDecisionClassEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Decision Classes') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphdecisionclass-form',
    templateUrl: './mjgraphdecisionclass.form.component.html'
})
export class MJGraphDecisionClassFormComponent extends BaseFormComponent {
    public record!: MJGraphDecisionClassEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'graphAndDecisionSettings', sectionName: 'Graph and Decision Settings', isExpanded: true },
            { sectionKey: 'auditAndHistory', sectionName: 'Audit and History', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

