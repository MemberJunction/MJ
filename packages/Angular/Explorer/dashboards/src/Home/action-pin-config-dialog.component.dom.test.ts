import { Component } from '@angular/core';
import { By } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { describe, it, expect, afterEach } from 'vitest';
import {
  Capture,
  ExpectNoAxeViolations,
  Query,
  QueryAll,
  RenderComponentFixture,
  Text,
  TypeInto,
} from '@memberjunction/ng-test-utils';
import {
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
} from '@memberjunction/ng-ui-components';
import {
  ActionPinConfigDialogComponent,
  type ActionPinConfigResult,
  type ActionPinParamConfig,
} from './action-pin-config-dialog.component';

/** Host wrapper with an external trigger button so focus entry and restoration are exercised end to end. */
@Component({
  standalone: false,
  selector: 'mj-test-action-pin-config-host',
  template: `
    <button type="button" class="test-trigger" (click)="Open()">Configure Pin</button>
    <mj-action-pin-config-dialog
      [Visible]="Visible"
      [ActionID]="'a1'"
      [ActionName]="'Run Report'"
      [ActionDescription]="null"
      (Result)="OnResult($event)">
    </mj-action-pin-config-dialog>
  `,
})
class ActionPinConfigHostComponent {
  Visible = false;
  Results: ActionPinConfigResult[] = [];

  Open(): void {
    this.Visible = true;
  }

  OnResult(result: ActionPinConfigResult): void {
    this.Results.push(result);
    this.Visible = false;
  }
}

const DIALOG_IMPORTS = [FormsModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective];

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const render = (inputs: Record<string, unknown> = {}) =>
  RenderComponentFixture(ActionPinConfigDialogComponent, {
    imports: DIALOG_IMPORTS,
    declarations: [ActionPinConfigDialogComponent],
    inputs: { Visible: true, ActionID: 'a1', ActionName: 'Run Report', ActionDescription: null, ...inputs },
  });

const renderHost = () => {
  const fixture = RenderComponentFixture(ActionPinConfigHostComponent, {
    imports: DIALOG_IMPORTS,
    declarations: [ActionPinConfigHostComponent, ActionPinConfigDialogComponent],
  });
  if (!fixture.nativeElement.isConnected) {
    document.body.appendChild(fixture.nativeElement);
  }
  fixture.detectChanges();
  return fixture;
};

const footerButtons = (f: ReturnType<typeof render>): HTMLButtonElement[] =>
  QueryAll(f, 'mj-dialog-actions button') as HTMLButtonElement[];

const saveBtn = (f: ReturnType<typeof render>): HTMLButtonElement => footerButtons(f)[0];
const cancelBtn = (f: ReturnType<typeof render>): HTMLButtonElement => footerButtons(f)[1];

describe('ActionPinConfigDialogComponent (DOM)', () => {
  const mountedRoots: HTMLElement[] = [];

  afterEach(() => {
    while (mountedRoots.length > 0) {
      mountedRoots.pop()?.remove();
    }
    document.body.innerHTML = '';
  });

  it('renders nothing when not visible', () => {
    const fixture = render({ Visible: false });
    expect(Query(fixture, '.mj-dialog-container')).toBeNull();
    expect(Query(fixture, '.mj-dialog-backdrop')).toBeNull();
  });

  it('renders the Pin Action title, accessible dialog attributes, and the action chip', () => {
    const fixture = render();
    const dialog = Query(fixture, '.mj-dialog-container');
    expect(dialog?.getAttribute('role')).toBe('dialog');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(Text(fixture, '.mj-dialog-title')).toBe('Pin Action');
    expect(Text(fixture, '.apc-action-chip')).toContain('Run Report');
  });

  it('uses full-screen phone mode on mobile viewports for its 640px desktop width', () => {
    const fixture = render();
    const mjDialog = fixture.debugElement.query(By.directive(MJDialogComponent)).componentInstance as MJDialogComponent;
    expect(mjDialog.PhoneMode).toBe('full');
    expect(Query(fixture, '.mj-dialog-container--full')).not.toBeNull();
  });

  it('seeds the live-preview title from the action name', () => {
    expect(Text(render(), '.apc-preview-title')).toBe('Run Report');
  });

  it('renders primary Pin to Home on the left and secondary Cancel on the right using mjButton', () => {
    const fixture = render();
    const buttons = footerButtons(fixture);
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toContain('Pin to Home');
    expect(buttons[0].classList.contains('mj-btn--primary')).toBe(true);
    expect(buttons[0].disabled).toBe(false);
    expect(buttons[1].textContent).toContain('Cancel');
    expect(buttons[1].classList.contains('mj-btn--secondary')).toBe(true);
  });

  it('disables Save when DisplayName is blank', async () => {
    const fixture = render();
    await fixture.whenStable();
    TypeInto(fixture, '#apc-name', '   ');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(saveBtn(fixture).disabled).toBe(true);
  });

  it('emits Result({Action:"cancel"}) on backdrop click and Cancel click', () => {
    const fixture = render();
    const result = Capture(fixture.componentInstance.Result);
    (Query(fixture, '.mj-dialog-backdrop') as HTMLElement).click();
    cancelBtn(fixture).click();
    expect(result).toEqual([{ Action: 'cancel' }, { Action: 'cancel' }]);
  });

  it('emits a non-cancel Result carrying the display name when Save is clicked', () => {
    const fixture = render();
    const result = Capture(fixture.componentInstance.Result);
    saveBtn(fixture).click();
    expect(result.length).toBe(1);
    const emitted = result[0] as { Action: string; Pin?: { DisplayName: string } };
    expect(emitted.Action).toBe('save');
    expect(emitted.Pin?.DisplayName).toBe('Run Report');
  });

  it('moves focus into #apc-name on open, traps Tab inside, closes once on Escape, and restores focus to the trigger', async () => {
    const fixture = renderHost();
    mountedRoots.push(fixture.nativeElement);

    const trigger = Query(fixture, '.test-trigger') as HTMLButtonElement;
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    fixture.detectChanges();
    await flushMicrotasks();

    const nameInput = Query(fixture, '#apc-name') as HTMLInputElement;
    expect(document.activeElement).toBe(nameInput);

    // Tab forward from the last button in the dialog wraps back to the first focusable control (close button).
    const closeBtn = Query(fixture, '.mj-dialog-close') as HTMLButtonElement;
    const cancel = Query(fixture, 'mj-dialog-actions button:last-of-type') as HTMLButtonElement;
    cancel.focus();
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    Query(fixture, '.mj-dialog-container')?.dispatchEvent(forwardTab);
    expect(document.activeElement).toBe(closeBtn);
    expect(forwardTab.defaultPrevented).toBe(true);

    // Shift+Tab from the first focusable control wraps back to the last focusable control (Cancel).
    const reverseTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    Query(fixture, '.mj-dialog-container')?.dispatchEvent(reverseTab);
    expect(document.activeElement).toBe(cancel);
    expect(reverseTab.defaultPrevented).toBe(true);

    // Escape closes once and restores focus back to the trigger button.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await flushMicrotasks();

    expect(fixture.componentInstance.Results).toEqual([{ Action: 'cancel' }]);
    expect(Query(fixture, '.mj-dialog-container')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('has no axe accessibility violations including parameter rows', async () => {
    const fixture = render();
    mountedRoots.push(fixture.nativeElement);
    if (!fixture.nativeElement.isConnected) {
      document.body.appendChild(fixture.nativeElement);
    }
    const sampleParams: ActionPinParamConfig[] = [
      { Name: 'Region', Description: 'Target region', IsRequired: true, DefaultValue: 'US', Mode: 'preset', PresetValue: 'US' },
      { Name: 'SinceDate', Description: 'Filter start date', IsRequired: false, DefaultValue: '', Mode: 'runtime', PresetValue: '' },
    ];
    fixture.componentInstance.Params = sampleParams;
    fixture.detectChanges();
    await ExpectNoAxeViolations(fixture);
  });
});
