import { Component } from '@angular/core';
import { MJNotetakerNoteEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Notetaker Notes') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjnotetakernote-form',
    templateUrl: './mjnotetakernote.form.component.html'
})
export class MJNotetakerNoteFormComponent extends BaseFormComponent {
    public record!: MJNotetakerNoteEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

