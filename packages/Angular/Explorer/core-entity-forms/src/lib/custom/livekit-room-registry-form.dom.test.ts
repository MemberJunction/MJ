import { describe, it, expect } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import { MJLiveKitRoomRegistryFormComponent } from '../generated/Entities/MJLiveKitRoomRegistry/mjlivekitroomregistry.form.component';
import { MJUserFormComponent } from '../generated/Entities/MJUser/mjuser.form.component';
import { CoreGeneratedFormsModule } from '../../public-api';

describe('MJLiveKitRoomRegistryFormComponent & MJUserFormComponent DOM parity', () => {
  it('registers MJLiveKitRoomRegistryFormComponent in ClassFactory for MJ: Live Kit Room Registries', () => {
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseFormComponent,
      'MJ: Live Kit Room Registries',
    );
    expect(registration).toBeDefined();
    expect(registration?.SubClass).toBe(MJLiveKitRoomRegistryFormComponent);
  });

  it('registers MJUserFormComponent in ClassFactory for MJ: Users', () => {
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseFormComponent, 'MJ: Users');
    expect(registration).toBeDefined();
    expect(registration?.SubClass).toBe(MJUserFormComponent);
  });

  it('exports CoreGeneratedFormsModule and generated form constructors', () => {
    expect(CoreGeneratedFormsModule).toBeTypeOf('function');
    expect(MJLiveKitRoomRegistryFormComponent).toBeTypeOf('function');
    expect(MJUserFormComponent).toBeTypeOf('function');
  });
});
