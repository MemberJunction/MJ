import { describe, it, expect } from 'vitest';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MJTabStripComponent } from '../lib/tab-strip/tab-strip.component';
import { MJTabComponent } from '../lib/tab/tab.component';
import { MJTabBodyComponent } from '../lib/tab-body/tab-body.component';

/**
 * Regression test for #7353:
 * MJTabStripComponent.innerRefreshTabVisibility() sets each projected MJTabBodyComponent's
 * TabVisible inside Promise.resolve().then(...) and only calls detectChanges() on the strip.
 * Because the bodies are content children in the host's view, the strip's detectChanges()
 * does not check them — so body [hidden]="!TabVisible" drifts out of sync with the checked
 * view value and triggers dev-mode NG0100 (ExpressionChangedAfterItHasBeenCheckedError).
 */
@Component({
  standalone: false,
  selector: 'mj-tab-strip-ng0100-host',
  template: `
    <mj-tabstrip>
      <mj-tab Name="A">Alpha</mj-tab>
      <mj-tab Name="B">Beta</mj-tab>
      <mj-tab-body>Body A</mj-tab-body>
      <mj-tab-body>Body B</mj-tab-body>
    </mj-tabstrip>
  `,
})
class TestHostComponent {}

@Component({
  standalone: false,
  selector: 'mj-tab-strip-ng0100-onpush-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-tabstrip>
      <mj-tab Name="A">Alpha</mj-tab>
      <mj-tab Name="B">Beta</mj-tab>
      <mj-tab-body>Body A</mj-tab-body>
      <mj-tab-body>Body B</mj-tab-body>
    </mj-tabstrip>
  `,
})
class OnPushTestHostComponent {}

@Component({
  standalone: false,
  selector: 'mj-tab-strip-ng0100-direct-binding-host',
  template: `
    <mj-tabstrip>
      <mj-tab Name="A">Alpha</mj-tab>
      <mj-tab-body [TabVisible]="InitiallyVisible">Body A</mj-tab-body>
    </mj-tabstrip>
  `,
})
class DirectBindingHostComponent {
  public InitiallyVisible = true;
}

function createHostFixture<T>(hostType: new () => T): ComponentFixture<T> {
  TestBed.configureTestingModule({
    imports: [CommonModule],
    declarations: [hostType, MJTabStripComponent, MJTabComponent, MJTabBodyComponent],
  });
  return TestBed.createComponent(hostType);
}

function bodyElements(fixture: ComponentFixture<unknown>): NodeListOf<HTMLElement> {
  return fixture.nativeElement.querySelectorAll('.tab-body') as NodeListOf<HTMLElement>;
}

function headerElements(fixture: ComponentFixture<unknown>): NodeListOf<HTMLElement> {
  return fixture.nativeElement.querySelectorAll('.single-tab') as NodeListOf<HTMLElement>;
}

function getStrip(fixture: ComponentFixture<unknown>): MJTabStripComponent {
  return fixture.debugElement.query(By.directive(MJTabStripComponent)).componentInstance as MJTabStripComponent;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('MJTabStripComponent / MJTabBodyComponent NG0100 (#7353)', () => {
  it('updates body [hidden] and passes checkNoChanges() on initial render without NG0100', async () => {
    const fixture = createHostFixture(TestHostComponent);
    fixture.detectChanges();

    await flushMicrotasks();

    // If MJTabBodyComponent did not own its view update when TabVisible changed in
    // innerRefreshTabVisibility(), Angular's dev-mode checkNoChanges() throws NG0100:
    // "Previous value for 'hidden': 'true'. Current value: 'false'."
    expect(() => fixture.checkNoChanges()).not.toThrow();

    const bodies = bodyElements(fixture);
    expect(bodies[0].hidden).toBe(false);
    expect(bodies[1].hidden).toBe(true);
  });

  it('updates body [hidden] and passes checkNoChanges() when switching tabs without NG0100', async () => {
    const fixture = createHostFixture(TestHostComponent);
    fixture.detectChanges();
    await flushMicrotasks();
    expect(() => fixture.checkNoChanges()).not.toThrow();

    headerElements(fixture)[1].click();
    await flushMicrotasks();

    expect(() => fixture.checkNoChanges()).not.toThrow();

    const bodies = bodyElements(fixture);
    expect(bodies[0].hidden).toBe(true);
    expect(bodies[1].hidden).toBe(false);
  });

  it('updates body [hidden] and passes checkNoChanges() inside an OnPush host without NG0100', async () => {
    const fixture = createHostFixture(OnPushTestHostComponent);
    fixture.detectChanges();
    await flushMicrotasks();

    expect(() => fixture.checkNoChanges()).not.toThrow();

    const bodies = bodyElements(fixture);
    expect(bodies[0].hidden).toBe(false);
    expect(bodies[1].hidden).toBe(true);

    getStrip(fixture).SelectedTabIndex = 1;
    await flushMicrotasks();

    expect(() => fixture.checkNoChanges()).not.toThrow();
    expect(bodies[0].hidden).toBe(true);
    expect(bodies[1].hidden).toBe(false);
  });

  it('handles direct TabVisible updates and template input bindings without NG0100', async () => {
    const fixture = createHostFixture(DirectBindingHostComponent);
    fixture.detectChanges();
    await flushMicrotasks();

    expect(() => fixture.checkNoChanges()).not.toThrow();

    const bodies = bodyElements(fixture);
    expect(bodies[0].hidden).toBe(false);

    const strip = getStrip(fixture);
    const body = strip.TabBodies[0];
    body.TabVisible = false;

    expect(() => fixture.checkNoChanges()).not.toThrow();
    expect(bodies[0].hidden).toBe(true);

    body.TabVisible = true;
    expect(() => fixture.checkNoChanges()).not.toThrow();
    expect(bodies[0].hidden).toBe(false);
  });

  it('does not throw if TabVisible is updated after the body is destroyed', async () => {
    const fixture = createHostFixture(TestHostComponent);
    fixture.detectChanges();
    await flushMicrotasks();

    const body = getStrip(fixture).TabBodies[1];
    fixture.destroy();

    expect(() => {
      body.TabVisible = true;
    }).not.toThrow();
  });
});
