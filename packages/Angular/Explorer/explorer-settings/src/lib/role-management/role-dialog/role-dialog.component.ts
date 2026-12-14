import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, OnChanges, SimpleChanges, inject, HostListener, ChangeDetectorRef, NgZone } from '@angular/core';

import { FormsModule, ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Metadata } from '@memberjunction/core';
import { MJRoleEntity } from '@memberjunction/core-entities';

import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { IsSystemRoleName } from '../system-roles';
export interface RoleDialogData {
  role?: MJRoleEntity;
  mode: 'create' | 'edit';
}

export interface RoleDialogResult {
  action: 'save' | 'cancel';
  role?: MJRoleEntity;
}

@Component({
  standalone: false,
  selector: 'mj-role-dialog',
  templateUrl: './role-dialog.component.html',
  styleUrls: ['./role-dialog.component.css']
})
export class RoleDialogComponent extends BaseAngularComponent implements OnInit, OnDestroy, OnChanges {
  @Input() Data: RoleDialogData | null = null;

  /** @deprecated Use {@link Data}. */
  @Input() set data(value: RoleDialogData | null) {
    this.Data = value;
  }
  /** @deprecated Use {@link Data}. */
  get data(): RoleDialogData | null {
    return this.Data;
  }
  @Input() Visible = false;

  /** @deprecated Use {@link Visible}. */
  @Input() set visible(value: RoleDialogComponent['Visible']) {
    this.Visible = value;
  }
  /** @deprecated Use {@link Visible}. */
  get visible(): RoleDialogComponent['Visible'] {
    return this.Visible;
  }
  @Output() Result = new EventEmitter<RoleDialogResult>();

  /**
   * @deprecated Use {@link Result}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (result) keeps working. Must stay AFTER Result: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() result = this.Result;

  private fb = inject(FormBuilder);
  private cdr = inject(ChangeDetectorRef);
  private ngZone = inject(NgZone);
  private get metadata() { return this.ProviderToUse; }
  public RoleForm: FormGroup;

  /** @deprecated Use {@link RoleForm}. */
  public get roleForm(): FormGroup {
    return this.RoleForm;
  }
  /** @deprecated Use {@link RoleForm}. */
  public set roleForm(value: FormGroup) {
    this.RoleForm = value;
  }
  public isLoading = false;
  public error: string | null = null;

  constructor() {
    super();
    this.RoleForm = this.fb.group({
      name: ['', [Validators.required, Validators.maxLength(50)]],
      description: [''],
      directoryId: ['', [Validators.maxLength(250)]],
      sqlName: ['', [Validators.maxLength(250)]]
    });
  }

  ngOnInit(): void {
    // Initial setup
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Angular keys a change by the name the parent bound, so each input is looked up under both
    // its current name and its deprecated alias.
    const dataChanged = !!(changes['Data'] ?? changes['data']);
    const visibleChanged = !!(changes['Visible'] ?? changes['visible']);

    if (dataChanged) {
      // A refused save belongs to the role it was raised on; the form is reused for the next one.
      this.error = null;
      if (this.Data?.role && this.IsEditMode) {
        this.loadRoleData();
      }
    }

    // Reset form if switching to create mode or dialog becomes visible
    if (visibleChanged && this.Visible && !this.IsEditMode) {
      this.resetForm();
    }
  }

  ngOnDestroy(): void {
    // Cleanup if needed
  }

  private resetForm(): void {
    this.RoleForm.reset({
      name: '',
      description: '',
      directoryId: '',
      sqlName: ''
    });
    // The form is reused: a system role edited earlier left Name disabled.
    this.RoleForm.get('name')?.enable();
    this.error = null;
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(event: Event): void {
    if (this.Visible) {
      this.onCancel();
    }
  }

  public get WindowTitle(): string {
    return this.IsEditMode ? 'Edit Role' : 'Create New Role';
  }

  /** @deprecated Use {@link WindowTitle}. */
  public get windowTitle(): string {
    return this.WindowTitle;
  }

  public get IsEditMode(): boolean {
    return this.Data?.mode === 'edit';
  }

  /** @deprecated Use {@link IsEditMode}. */
  public get isEditMode(): boolean {
    return this.IsEditMode;
  }

  public get IsSystemRole(): boolean {
    return IsSystemRoleName(this.Data?.role?.Name);
  }

  /** @deprecated Use {@link IsSystemRole}. */
  public get isSystemRole(): boolean {
    return this.IsSystemRole;
  }

  private loadRoleData(): void {
    if (!this.Data?.role) return;

    const role = this.Data.role;
    this.RoleForm.patchValue({
      name: role.Name,
      description: role.Description,
      directoryId: role.DirectoryID,
      sqlName: role.SQLName
    });

    // Name is read-only for system roles; the form is reused, so set it both ways.
    const nameControl = this.RoleForm.get('name');
    if (this.IsSystemRole) nameControl?.disable();
    else nameControl?.enable();
  }

  public async OnSubmit(): Promise<void> {
    if (this.RoleForm.invalid) {
      this.markFormGroupTouched(this.RoleForm);
      return;
    }

    this.isLoading = true;
    this.error = null;

    try {
      let role: MJRoleEntity;

      if (this.IsEditMode && this.Data?.role) {
        // Edit existing role
        role = this.Data.role;
      } else {
        // Create new role
        role = await this.metadata.GetEntityObject<MJRoleEntity>('MJ: Roles');
        role.NewRecord();
      }

      // Update role properties
      const formValue = this.RoleForm.getRawValue();
      
      // Only update name if not a system role
      if (!this.IsSystemRole) {
        role.Name = formValue.name;
      }
      
      role.Description = formValue.description;
      role.DirectoryID = formValue.directoryId || null;
      role.SQLName = formValue.sqlName || null;

      // Save role
      const saveResult = await role.Save();
      if (!saveResult) {
        throw new Error(role.LatestResult?.Message || 'Failed to save role');
      }

      this.Result.emit({ action: 'save', role });

    } catch (error: unknown) {
      console.error('Error saving role:', error);
      // Edit writes onto the list's own entity; undo what did not save so the list stays truthful.
      if (this.IsEditMode) this.Data?.role?.Revert();
      this.ngZone.run(() => {
        this.error = error instanceof Error ? error.message : 'An unexpected error occurred';
        this.cdr.markForCheck();
      });
    } finally {
      this.ngZone.run(() => {
        this.isLoading = false;
        this.cdr.markForCheck();
      });
    }
  }

  /** @deprecated Use {@link OnSubmit}. */
  public async onSubmit(): Promise<void> {
    return this.OnSubmit();
  }

  public onCancel(): void {
    this.Result.emit({ action: 'cancel' });
  }

  private markFormGroupTouched(formGroup: FormGroup): void {
    Object.keys(formGroup.controls).forEach(key => {
      const control = formGroup.get(key);
      control?.markAsTouched();
    });
  }
}