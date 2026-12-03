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
} from '@memberjunction/ng-test-utils';
import {
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
} from '@memberjunction/ng-ui-components';
import type { HomeAppPinnedItem } from '@memberjunction/ng-shared';
import {
  ActionPinRunnerDialogComponent,
  type ActionPinRunResult,
} from './action-pin-runner-dialog.component';

const PIN = { DisplayName: 'Send Welcome Email' } as unknown as HomeAppPinnedItem;

const PIN_WITH_PARAMS = {
  DisplayName: 'Export Weekly Report',
  Configuration: {
    actionId: 'a1',
    actionName: 'Export Report',
    runtimeParamNames: ['RecipientEmail', 'Format'],
  },
} as unknown as HomeAppPinnedItem;

/** Host wrapper with an external trigger button to exercise focus entry, Tab trap, Escape, and focus restoration. */
@Component({
  standalone: false,
  selector: 'mj-test-action-pin-runner-host',
  template: `
    <button type="button" class="test-run-trigger" (click)="Open()">Run Pin</button>
    <mj-action-pin-runner-dialog
      [Visible]="Visible"
      [Pin]="Pin"
      (Result)="OnResult($event)">
    </mj-action-pin-runner-dialog>
  `,
})
class ActionPinRunnerHostComponent {
  Visible = false;
  Pin: HomeAppPinnedItem | null = PIN_WITH_PARAMS;
  Results: ActionPinRunResult[] = [];

  Open(): void {
    this.Visible = true;
  }

  OnResult(result: ActionPinRunResult): void {
    this.Results.push(result);
    this.Visible = false;
  }
}

const DIALOG_IMPORTS = [FormsModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective];

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const render = (Visible: boolean, Pin: HomeAppPinnedItem | null = PIN) =>
  RenderComponentFixture(ActionPinRunnerDialogComponent, {
    imports: DIALOG_IMPORTS,
    declarations: [ActionPinRunnerDialogComponent],
    inputs: { Pin, Visible },
  });

const renderHost = () => {
  const fixture = RenderComponentFixture(ActionPinRunnerHostComponent, {
    imports: DIALOG_IMPORTS,
    declarations: [ActionPinRunnerHostComponent, ActionPinRunnerDialogComponent],
  });
  if (!fixture.nativeElement.isConnected) {
    document.body.appendChild(fixture.nativeElement);
  }
  fixture.detectChanges();
  return fixture;
};

const footerButtons = (f: ReturnType<typeof render>): HTMLButtonElement[] =>
  QueryAll(f, 'mj-dialog-actions button') as HTMLButtonElement[];

describe('ActionPinRunnerDialogComponent (DOM)', () => {
  const mountedRoots: HTMLElement[] = [];

  afterEach(() => {
    while (mountedRoots.length > 0) {
      mountedRoots.pop()?.remove();
    }
    document.body.innerHTML = '';
  });

  it('renders nothing when not visible', () => {
    const fixture = render(false);
    expect(Query(fixture, '.mj-dialog-container')).toBeNull();
    expect(Query(fixture, '.mj-dialog-backdrop')).toBeNull();
  });

  it('renders nothing when there is no pin', () => {
    const fixture = render(true, null);
    expect(Query(fixture, '.mj-dialog-container')).toBeNull();
    expect(Query(fixture, '.mj-dialog-backdrop')).toBeNull();
  });

  it('renders accessible dialog semantics, title from the pin display name, and the hero banner', () => {
    const fixture = render(true);
    const dialog = Query(fixture, '.mj-dialog-container');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('role')).toBe('dialog');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(Text(fixture, '.mj-dialog-title')).toBe('Send Welcome Email');
    expect(Text(fixture, '.apr-hero-title')).toContain('Send Welcome Email');
  });

  it('uses full-screen phone mode on mobile viewports for its 480px desktop width', () => {
    const fixture = render(true);
    const mjDialog = fixture.debugElement.query(By.directive(MJDialogComponent)).componentInstance as MJDialogComponent;
    expect(mjDialog.PhoneMode).toBe('full');
    expect(Query(fixture, '.mj-dialog-container--full')).not.toBeNull();
  });

  it('shows the no-input-needed state and primary-left / secondary-right mjButtons', () => {
    const fixture = render(true);
    const noFields = Query(fixture, '.apr-no-fields');
    expect(noFields).not.toBeNull();
    expect(noFields?.textContent).toContain('no input needed');

    const buttons = footerButtons(fixture);
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toContain('Run action');
    expect(buttons[0].classList.contains('mj-btn--primary')).toBe(true);
    expect(buttons[1].textContent).toContain('Cancel');
    expect(buttons[1].classList.contains('mj-btn--secondary')).toBe(true);
  });

  it('emits Result({Closed:true}) on backdrop click and Cancel click, but blocks closing while running', () => {
    const fixture = render(true);
    const result = Capture(fixture.componentInstance.Result);
    (Query(fixture, '.mj-dialog-backdrop') as HTMLElement).click();
    footerButtons(fixture)[1].click();
    expect(result).toEqual([{ Closed: true }, { Closed: true }]);

    fixture.componentInstance.IsRunning = true;
    fixture.detectChanges();
    (Query(fixture, '.mj-dialog-backdrop') as HTMLElement).click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(result).toHaveLength(2);
  });

  it('moves focus into the first runtime field on open, traps Tab inside, closes once on Escape, and restores focus to trigger', async () => {
    const fixture = renderHost();
    mountedRoots.push(fixture.nativeElement);

    const trigger = Query(fixture, '.test-run-trigger') as HTMLButtonElement;
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    fixture.detectChanges();
    await flushMicrotasks();

    const firstField = Query(fixture, '#rf-RecipientEmail') as HTMLInputElement;
    expect(document.activeElement).toBe(firstField);

    // Tab forward from the last button (Cancel) wraps to the first focusable control (close button).
    const closeBtn = Query(fixture, '.mj-dialog-close') as HTMLButtonElement;
    const cancel = Query(fixture, 'mj-dialog-actions button:last-of-type') as HTMLButtonElement;
    cancel.focus();
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    Query(fixture, '.mj-dialog-container')?.dispatchEvent(forwardTab);
    expect(document.activeElement).toBe(closeBtn);
    expect(forwardTab.defaultPrevented).toBe(true);

    // Shift+Tab from close button wraps back to Cancel.
    const reverseTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    Query(fixture, '.mj-dialog-container')?.dispatchEvent(reverseTab);
    expect(document.activeElement).toBe(cancel);
    expect(reverseTab.defaultPrevented).toBe(true);

    // Escape closes once and restores focus to trigger.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await flushMicrotasks();

    expect(fixture.componentInstance.Results).toEqual([{ Closed: true }]);
    expect(Query(fixture, '.mj-dialog-container')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('has no axe accessibility violations with runtime input fields', async () => {
    const fixture = render(true, PIN_WITH_PARAMS);
    mountedRoots.push(fixture.nativeElement);
    if (!fixture.nativeElement.isConnected) {
      document.body.appendChild(fixture.nativeElement);
    }
    await ExpectNoAxeViolations(fixture);
  });
});
