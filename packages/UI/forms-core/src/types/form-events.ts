import type { FormChromeLayoutMode } from './form-schema.js';

/**
 * Cancellable base class for all L0 form lifecycle events.
 * Handlers can cancel default behavior synchronously by setting `Cancel = true`.
 */
export class MJCancellableFormEventArgs {
  Cancel = false;
  CancelReason?: string;
}

export class BeforeSaveFormEventArgs extends MJCancellableFormEventArgs {
  ValidateBeforeSave: boolean;

  constructor(validateBeforeSave: boolean) {
    super();
    this.ValidateBeforeSave = validateBeforeSave;
  }
}

export interface FormSaveResult {
  Success: boolean;
  ErrorMessage?: string;
  DurationMs?: number;
}

export interface AfterSaveFormEventArgs {
  EntityName: string;
  RecordId: string;
  RecordDisplayName?: string;
  Result: FormSaveResult;
}

export class BeforeDeleteFormEventArgs extends MJCancellableFormEventArgs {}

export interface AfterDeleteFormEventArgs {
  EntityName: string;
  RecordId: string;
}

export class BeforeCancelFormEventArgs extends MJCancellableFormEventArgs {}

export class BeforeRefreshFormEventArgs extends MJCancellableFormEventArgs {}

export class BeforeNavigateFormEventArgs extends MJCancellableFormEventArgs {
  EntityName: string;
  RecordId: string;

  constructor(entityName: string, recordId: string) {
    super();
    this.EntityName = entityName;
    this.RecordId = recordId;
  }
}

export class BeforeLayoutResolveFormEventArgs extends MJCancellableFormEventArgs {
  Layout: FormChromeLayoutMode;

  constructor(layout: FormChromeLayoutMode) {
    super();
    this.Layout = layout;
  }
}

export class AfterLayoutResolvedFormEventArgs {
  Layout: FormChromeLayoutMode;

  constructor(layout: FormChromeLayoutMode) {
    this.Layout = layout;
  }
}

export class BeforeSectionActivateFormEventArgs extends MJCancellableFormEventArgs {
  GroupKey: string;

  constructor(groupKey: string) {
    super();
    this.GroupKey = groupKey;
  }
}

export class AfterSectionActivatedFormEventArgs {
  GroupKey: string;

  constructor(groupKey: string) {
    this.GroupKey = groupKey;
  }
}

export interface FieldValueChangedEventArgs {
  FieldName: string;
  OldValue: unknown;
  NewValue: unknown;
}

export interface FormNotificationPayload {
  Message: string;
  Type: 'success' | 'error' | 'warning' | 'info';
  Duration: number;
}

export interface CustomToolbarButton {
  Key: string;
  Name: string;
  Description: string;
  Icon: string;
  Visible?: boolean;
  Disabled?: boolean;
  CssClass?: string;
}

export interface CustomToolbarButtonClickEventArgs {
  ButtonKey: string;
  Button: CustomToolbarButton;
}
