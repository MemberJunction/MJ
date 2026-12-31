import { Directive, ElementRef, Renderer2, Input, OnInit, OnDestroy, HostListener } from '@angular/core';
import { BaseEntity, CompositeKey, EntityField, EntityInfo, LogStatus, Metadata } from '@memberjunction/core';
import { NavigationService } from '@memberjunction/ng-shared';
import { BaseLink } from './ng-base-link';

@Directive({
  standalone: false,
  selector: '[mjFieldLink]'
})
export class FieldLink extends BaseLink implements OnInit, OnDestroy {

  @Input('record') record!: BaseEntity; // Input variable to get the entity record
  @Input('fieldName') fieldName!: string; // Input variable to get the fieldInfo — case-violation-ok-legacy-back-compat: the explicit binding alias is the contract, so renaming the property changes nothing
  @Input('replaceText') replaceText: boolean = true ; // — case-violation-ok-legacy-back-compat: the explicit binding alias is the contract, so renaming the property changes nothing

  private _targetEntity: string = '';
  private _targetEntityInfo: EntityInfo | undefined;
  private _targetRecordID: number = 0;
  private _destroyed = false;
  private _removeNameRetry: (() => void) | null = null;

  constructor(
    private el: ElementRef,
    private renderer: Renderer2,
    private navigationService: NavigationService
  ) {
    super();
  }

  public get field(): EntityField {
    if (!this.record) throw new Error('entity not set');
    if (!this.fieldName) throw new Error('fieldName not set');
    const field = this.record.Fields.find(f => f.Name === this.fieldName);
    if (!field) throw new Error(`Unable to find field ${this.fieldName} in entity ${this.record.EntityInfo.Name}`);
    return field;
  }

  ngOnInit() {
    const relatedEntity = this.field.EntityFieldInfo.RelatedEntity;
    if (relatedEntity && relatedEntity.length > 0) {
      this._targetEntity = relatedEntity;
      this._targetRecordID = this.field.Value;
      const md = this.ProviderToUse;
      this._targetEntityInfo = md.Entities.find(e => e.Name === relatedEntity);
      if (!this._targetEntityInfo)
        throw new Error('Related entity not found in metadata: ' + relatedEntity);

      this.CreateLink(this.el, this.field, this.renderer, '', false);
      
      if (this.replaceText) { 
        // replace the value of the field with the record name
        // first see if we already have the value locally using metadata for RelatedEntityNameFieldMap
        if (this.field.EntityFieldInfo.RelatedEntityNameFieldMap && 
            this.field.EntityFieldInfo.RelatedEntityNameFieldMap.length > 0) {
          const nameField = this.field.EntityFieldInfo.RelatedEntityNameFieldMap;
          const nameFieldValue = this.record.Get(nameField)
          if (nameFieldValue && nameFieldValue.length > 0)
            this.renderer.setProperty(this.el.nativeElement, 'textContent', nameFieldValue);
        }
        else if (this.field.Value) {
          // make sure that this.field.Value is not null or undefined

          // we didn't have the related field mapping info (above), no related entity name field map provided in the entity field metadata, so do a lookup
          // requires a server round trip and hitting the DB, so we try to avoid this

          let compositeKey: CompositeKey = new CompositeKey([{
            FieldName: this._targetEntityInfo.FirstPrimaryKey.Name, // first-pk-ok: FK target — a foreign-key column references exactly one key column
            Value: this.field.Value
          }]);
          void this.showRecordName(relatedEntity, compositeKey);
        }
      }
    }
    else {
        LogStatus('no linked entity found for field: ' + this.field.Name);
    }
  }

  ngOnDestroy(): void {
    this._destroyed = true;
    this._removeNameRetry?.();
  }

  /** Replaces the key with the record's name. A failed lookup leaves the key and offers a retry. */
  private async showRecordName(entityName: string, key: CompositeKey): Promise<void> {
    try {
      const recordName = await this.ProviderToUse.GetEntityRecordName(entityName, key);
      if (recordName) {
        this.renderer.setProperty(this.el.nativeElement, 'textContent', recordName);
      }
    } catch {
      if (this._destroyed) return;
      this.showNameRetry(() => void this.showRecordName(entityName, key));
    }
  }

  /** Puts a retry button after the link; pressing it removes the button and runs `retry`. */
  private showNameRetry(retry: () => void): void {
    const link = this.el.nativeElement.parentNode;
    const container = link.parentNode;
    const label = 'The name could not be loaded. Retry';
    const button = this.renderer.createElement('button');
    this.renderer.setAttribute(button, 'type', 'button');
    this.renderer.setAttribute(button, 'title', label);
    this.renderer.setAttribute(button, 'aria-label', label);
    this.renderer.setProperty(button, 'textContent', 'Retry');
    const stopListening = this.renderer.listen(button, 'click', (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      this._removeNameRetry?.();
      retry();
    });
    this._removeNameRetry = () => {
      stopListening();
      this.renderer.removeChild(container, button);
      this._removeNameRetry = null;
    };
    this.renderer.insertBefore(container, button, this.renderer.nextSibling(link));
  }

  @HostListener('click', ['$event'])
  onClick(event: Event) {
    event.preventDefault();
    if (!this._targetEntityInfo)
      throw new Error('targetEntityInfo not set');

    // Create CompositeKey for navigation - we only support foreign keys with a single value at present
    const compositeKey = new CompositeKey([{
      FieldName: this._targetEntityInfo.FirstPrimaryKey.Name, // first-pk-ok: FK target — a foreign-key column references exactly one key column
      Value: this._targetRecordID
    }]);

    // Use NavigationService for consistent navigation behavior
    this.navigationService.OpenEntityRecord(this._targetEntity, compositeKey);
  }
}
