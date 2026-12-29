import { describe, it, expect, vi } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { MJBrandKitEntity } from '@memberjunction/core-entities';
import type { BaseFormComponent } from '@memberjunction/ng-base-forms';
import { BrandKitGenerationPolicyPanelComponent } from './brand-kit-generation-policy.panel';
import { MJBrandKitFormComponentExtended } from '../../custom/BrandKits/brand-kit-form.component';

@Component({ standalone: true, selector: 'mj-collapsible-panel', template: '<ng-content></ng-content>' })
class CollapsiblePanelStub {
  @Input() SectionKey = '';
  @Input() SectionName = '';
  @Input() Icon = '';
  @Input() Order: number | null = null;
  @Input() Form: unknown;
  @Input() FormContext: unknown;
}

@Component({
  standalone: true,
  selector: 'mj-brand-kit-generation-policy-editor',
  template: '<div data-testid="stub-policy-editor" [attr.data-show-save]="ShowSaveButton">{{ BrandKit?.Name }}</div>',
})
class PolicyEditorStub {
  @Input() BrandKit: MJBrandKitEntity | null = null;
  @Input() Provider: unknown = null;
  @Input() Readonly = false;
  @Input() ShowSaveButton = true;
  @Output() PolicyChanged = new EventEmitter<object>();
}

describe('BrandKitGenerationPolicyPanelComponent (DOM)', () => {
  it('mounts mj-brand-kit-generation-policy-editor with the host Record and ShowSaveButton=false', () => {
    TestBed.configureTestingModule({
      imports: [CollapsiblePanelStub, PolicyEditorStub],
      declarations: [BrandKitGenerationPolicyPanelComponent],
    });
    const fixture = TestBed.createComponent(BrandKitGenerationPolicyPanelComponent);
    fixture.componentRef.setInput('Record', { ID: 'KIT-1', Name: 'Policy Kit' } as unknown as MJBrandKitEntity);
    fixture.componentRef.setInput('FormComponent', { ProviderToUse: { ID: 'PROV' } } as unknown as BaseFormComponent);
    fixture.detectChanges();

    const editor = fixture.nativeElement.querySelector('[data-testid="stub-policy-editor"]');
    expect(editor).not.toBeNull();
    expect(editor.textContent).toContain('Policy Kit');
    expect(editor.getAttribute('data-show-save')).toBe('false');
  });

  it('forwards FormComponent.ProviderToUse via HostProvider getter', () => {
    TestBed.configureTestingModule({
      imports: [CollapsiblePanelStub, PolicyEditorStub],
      declarations: [BrandKitGenerationPolicyPanelComponent],
    });
    const fixture = TestBed.createComponent(BrandKitGenerationPolicyPanelComponent);
    const fakeProvider = { CurrentUser: { ID: 'U1' } };
    fixture.componentRef.setInput('FormComponent', { ProviderToUse: fakeProvider } as unknown as BaseFormComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.HostProvider).toBe(fakeProvider);
  });

  it('returns null HostProvider when FormComponent is not set', () => {
    TestBed.configureTestingModule({
      imports: [CollapsiblePanelStub, PolicyEditorStub],
      declarations: [BrandKitGenerationPolicyPanelComponent],
    });
    const fixture = TestBed.createComponent(BrandKitGenerationPolicyPanelComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.HostProvider).toBeNull();
  });

  it('re-renders the Brand Kit form preview when the structured editor changes the policy', () => {
    TestBed.configureTestingModule({
      imports: [CollapsiblePanelStub, PolicyEditorStub],
      declarations: [BrandKitGenerationPolicyPanelComponent],
    });
    const fixture = TestBed.createComponent(BrandKitGenerationPolicyPanelComponent);
    // A prototype-only instance: the panel only needs `instanceof` + OnPreviewFieldChanged.
    const form: MJBrandKitFormComponentExtended = Object.create(MJBrandKitFormComponentExtended.prototype);
    const refresh = vi.spyOn(form, 'OnPreviewFieldChanged').mockImplementation(() => undefined);
    fixture.componentRef.setInput('Record', { ID: 'KIT-1', Name: 'Policy Kit' } as unknown as MJBrandKitEntity);
    fixture.componentRef.setInput('FormComponent', form);
    fixture.detectChanges();

    const stub = fixture.debugElement.children[0].query((d) => d.componentInstance instanceof PolicyEditorStub).componentInstance as PolicyEditorStub;
    stub.PolicyChanged.emit({ AllowGeneratedImages: false });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
