import { Component } from '@angular/core';
import { MJSplitTestSnapshotEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Split Test Snapshots') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestsnapshot-form',
    templateUrl: './mjsplittestsnapshot.form.component.html'
})
export class MJSplitTestSnapshotFormComponent extends BaseFormComponent {
    public record!: MJSplitTestSnapshotEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

