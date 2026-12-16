import { Component } from '@angular/core';
import { MJLiveKitRoomRegistryEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Live Kit Room Registries') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjlivekitroomregistry-form',
    templateUrl: './mjlivekitroomregistry.form.component.html'
})
export class MJLiveKitRoomRegistryFormComponent extends BaseFormComponent {
    public record!: MJLiveKitRoomRegistryEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

