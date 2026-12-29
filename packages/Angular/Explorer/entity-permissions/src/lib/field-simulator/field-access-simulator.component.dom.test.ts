import { describe, it, expect } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { createFakeProvider } from '@memberjunction/ng-test-utils';
import { FieldAccessSimulatorComponent } from './field-access-simulator.component';
import { EntityPermissionsModule } from '../module';

/**
 * The simulator loads its user list once it initializes. Starting that load from a template
 * getter flipped the loading flag during change detection, which Angular's dev-mode check reports
 * as ExpressionChangedAfterItHasBeenChecked on first render.
 */
describe('FieldAccessSimulatorComponent (DOM)', () => {
  it('renders and loads its users without changing a binding mid-check', async () => {
    TestBed.configureTestingModule({ imports: [EntityPermissionsModule] });
    const fixture = TestBed.createComponent(FieldAccessSimulatorComponent);
    const provider = createFakeProvider({
      runViewResults: (params) =>
        params.EntityName === 'MJ: Users' ? [{ ID: 'U1', Name: 'Ada', Email: 'ada@example.test' }] : [],
      roles: [],
    });
    fixture.componentRef.setInput('Provider', provider);
    fixture.componentRef.setInput('EntityName', '');

    expect(() => fixture.detectChanges()).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(() => fixture.detectChanges()).not.toThrow();

    const options = Array.from(fixture.nativeElement.querySelectorAll('option') as NodeListOf<HTMLOptionElement>).map((o) => o.textContent?.trim());
    expect(options).toContain('Ada');
  });
});
