import { Component } from '@angular/core';
import { MJProcessRunItemEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Process Run Items') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjprocessrunitem-form',
    templateUrl: './mjprocessrunitem.form.component.html'
})
export class MJProcessRunItemFormComponent extends BaseFormComponent {
    public record!: MJProcessRunItemEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

