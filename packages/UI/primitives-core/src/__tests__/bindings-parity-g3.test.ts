import { Component, signal } from '@angular/core'; // mj-ui-layers-allow: G3 parity test exercises ./angular tracer binding
import { TestBed } from '@angular/core/testing'; // mj-ui-layers-allow: G3 parity test exercises ./angular tracer binding
import { cleanup, fireEvent as domFireEvent, render as renderReact } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJSurfaceBodyDirective,
  MJSurfaceComponent,
  MJSurfaceFooterDirective,
  MJSurfaceHeaderDirective,
  MJWorkspaceMemberSurfaceComponent,
} from '../angular/index.js';
import {
  CreateComponentSpecPrimitiveHostProps,
  DefaultUserRoleBadge,
  WorkspaceOrgDirectorySpecComponent,
  type WorkspaceDirectoryUserComponents,
  type WorkspaceOrgDirectoryData,
} from '../component-spec/index.js';
import { ComputeRowProps, ComputeSurfaceProps } from '../core/index.js';
import {
  Row,
  RowContent,
  RowLeading,
  RowTrailing,
  RovingGroup,
  Surface,
  SurfaceBody,
  SurfaceFooter,
  SurfaceHeader,
} from '../react/index.js';
import { ResolveNativeRowStyle, ResolveNativeSurfaceStyle } from '../react-native/index.js';
import { CROSS_SURFACE_CASES, WORKSPACE_PARITY_FIXTURE } from './fixtures/workspace-fixture.js';

@Component({
  standalone: true,
  imports: [
    MJSurfaceComponent,
    MJSurfaceHeaderDirective,
    MJSurfaceBodyDirective,
    MJSurfaceFooterDirective,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJWorkspaceMemberSurfaceComponent,
  ],
  template: `
    <mj-surface
      [Level]="level()"
      [Elevation]="elevation()"
      [Interactive]="interactive()"
      [Selected]="selected()"
      [Hovered]="hovered()"
      [Padding]="padding()"
      [Radius]="radius()"
      [Tone]="tone()"
      [VisualRole]="visualRole()"
    >
      <div mjSurfaceHeader>Header</div>
      <div mjSurfaceBody>Body</div>
      <div mjSurfaceFooter>Footer</div>
    </mj-surface>

    <mj-workspace-member-surface
      [OrganizationName]="orgName"
      [Members]="members"
      [SelectedMemberId]="selectedMemberId()"
      (MemberSelected)="onSelected($event)"
    />
  `,
})
class AngularParityHostComponent {
  public readonly level = signal<string>('base');
  public readonly elevation = signal<string>('none');
  public readonly interactive = signal<boolean>(false);
  public readonly selected = signal<boolean>(false);
  public readonly hovered = signal<boolean>(false);
  public readonly padding = signal<string>('md');
  public readonly radius = signal<string>('surface');
  public readonly tone = signal<string>('neutral');
  public readonly visualRole = signal<string>('surface');

  public readonly orgName = WORKSPACE_PARITY_FIXTURE.Organization.Name;
  public readonly members = WORKSPACE_PARITY_FIXTURE.Memberships.map((m) => ({
    Id: m.ID,
    FullName: m.FullName,
    RoleTitle: m.RoleName,
    StatusLabel: m.Status,
    Tone: m.Tone,
    Disabled: m.Disabled,
  }));
  public readonly selectedMemberId = signal<string | null>(WORKSPACE_PARITY_FIXTURE.SelectedMemberId);
  public readonly selectedEvents: string[] = [];

  public onSelected(id: string): void {
    this.selectedEvents.push(id);
    this.selectedMemberId.set(id);
  }
}

describe('Gate G3 Cross-Surface Parity (Angular, Web React, ComponentSpec primitives prop, React Native)', () => {
  afterEach(() => {
    cleanup();
    TestBed.resetTestingModule();
  });

  it('produces identical surface classes, sunken guards, and --_mj-* custom properties across all 4 surfaces', () => {
    for (const testCase of CROSS_SURFACE_CASES) {
      const expected = ComputeSurfaceProps(testCase);

      // 1. Angular 21 binding
      const fixture = TestBed.createComponent(AngularParityHostComponent);
      fixture.componentInstance.level.set(testCase.Level);
      fixture.componentInstance.elevation.set(testCase.Elevation);
      fixture.componentInstance.interactive.set(testCase.Interactive);
      fixture.componentInstance.selected.set(testCase.Selected);
      fixture.componentInstance.hovered.set(testCase.Hovered);
      fixture.componentInstance.padding.set(testCase.Padding);
      fixture.componentInstance.radius.set(testCase.Radius);
      fixture.componentInstance.tone.set(testCase.Tone);
      fixture.componentInstance.visualRole.set(testCase.VisualRole);
      fixture.detectChanges();

      const ngSurface = fixture.nativeElement.querySelector('mj-surface') as HTMLElement;
      expect(Array.from(ngSurface.classList).sort()).toEqual([...expected.Classes].sort());
      for (const [cssVar, cssVal] of Object.entries(expected.CssVars)) {
        expect(ngSurface.style.getPropertyValue(cssVar)).toBe(cssVal);
      }

      // 2. Plain Web React binding
      const reactResult = renderReact(
        createElement(
          Surface,
          {
            'data-testid': `react-${testCase.Label}`,
            Level: testCase.Level,
            Elevation: testCase.Elevation,
            Interactive: testCase.Interactive,
            Selected: testCase.Selected,
            Hovered: testCase.Hovered,
            Padding: testCase.Padding,
            Radius: testCase.Radius,
            Tone: testCase.Tone,
            VisualRole: testCase.VisualRole,
          },
          createElement(SurfaceHeader, null, 'Header'),
          createElement(SurfaceBody, null, 'Body'),
          createElement(SurfaceFooter, null, 'Footer'),
        ),
      );
      const reactSurface = reactResult.getByTestId(`react-${testCase.Label}`);
      expect(Array.from(reactSurface.classList).sort()).toEqual([...expected.Classes].sort());
      for (const [cssVar, cssVal] of Object.entries(expected.CssVars)) {
        expect(reactSurface.style.getPropertyValue(cssVar)).toBe(cssVal);
      }

      // 3. ComponentSpec dedicated primitives prop binding
      const specHostProps = CreateComponentSpecPrimitiveHostProps({ Data: {} });
      const PrimitiveSurface = specHostProps.primitives.Surface;
      const specResult = renderReact(
        createElement(PrimitiveSurface, {
          'data-testid': `spec-${testCase.Label}`,
          Level: testCase.Level,
          Elevation: testCase.Elevation,
          Interactive: testCase.Interactive,
          Selected: testCase.Selected,
          Hovered: testCase.Hovered,
          Padding: testCase.Padding,
          Radius: testCase.Radius,
          Tone: testCase.Tone,
          VisualRole: testCase.VisualRole,
        }),
      );
      const specSurface = specResult.getByTestId(`spec-${testCase.Label}`);
      expect(Array.from(specSurface.classList).sort()).toEqual([...expected.Classes].sort());

      // 4. React Native style/state parity (sunken guard & tone resolution)
      const rnStyle = ResolveNativeSurfaceStyle(testCase);
      if (testCase.Level === 'sunken') {
        expect(rnStyle.borderColor).not.toBe('rgb(0, 118, 182)');
      }

      cleanup();
      TestBed.resetTestingModule();
    }
  });

  it('maintains identical multi-entity row ARIA, roving tabindex, disabled guard, and P12 ComponentSpec isolation', () => {
    // 1. Angular workspace list (@if / @for / @switch)
    const ngFixture = TestBed.createComponent(AngularParityHostComponent);
    ngFixture.detectChanges();
    const ngRows = Array.from(ngFixture.nativeElement.querySelectorAll('mj-workspace-member-surface mj-row')) as HTMLElement[];
    expect(ngRows).toHaveLength(3);
    expect(ngRows[0]?.getAttribute('role')).toBe('option');
    expect(ngRows[0]?.getAttribute('aria-selected')).toBe('true');
    expect(ngRows[0]?.getAttribute('tabindex')).toBe('0');
    expect(ngRows[1]?.getAttribute('aria-selected')).toBe('false');
    expect(ngRows[1]?.getAttribute('tabindex')).toBe('-1');
    expect(ngRows[2]?.getAttribute('aria-disabled')).toBe('true');
    expect(ngRows[2]?.getAttribute('tabindex')).toBeNull();

    domFireEvent.click(ngRows[1]!);
    ngFixture.detectChanges();
    expect(ngFixture.componentInstance.selectedEvents).toEqual(['mem-102']);
    domFireEvent.click(ngRows[2]!);
    expect(ngFixture.componentInstance.selectedEvents).toEqual(['mem-102']);

    // 2. Plain Web React workspace list
    const reactSelected: string[] = [];
    const reactView = renderReact(
      createElement(
        Surface,
        { Level: WORKSPACE_PARITY_FIXTURE.SurfaceLevel, Elevation: 'sm' },
        createElement(
          RovingGroup,
          { role: 'listbox', 'aria-label': WORKSPACE_PARITY_FIXTURE.Organization.Name },
          ...WORKSPACE_PARITY_FIXTURE.Memberships.map((m) =>
            createElement(
              Row,
              {
                key: m.ID,
                'data-testid': `react-row-${m.ID}`,
                Interactive: true,
                ItemRole: WORKSPACE_PARITY_FIXTURE.ItemRole,
                Selected: m.ID === WORKSPACE_PARITY_FIXTURE.SelectedMemberId,
                Disabled: Boolean(m.Disabled),
                Tone: m.Tone,
                OnAfterSelect: () => reactSelected.push(m.ID),
              },
              createElement(RowLeading, null, m.Status),
              createElement(RowContent, null, m.FullName),
              createElement(RowTrailing, null, m.RoleName),
            ),
          ),
        ),
      ),
    );
    const reactRow0 = reactView.getByTestId('react-row-mem-101');
    const reactRow1 = reactView.getByTestId('react-row-mem-102');
    const reactRow2 = reactView.getByTestId('react-row-mem-103');
    expect(reactRow0.getAttribute('role')).toBe('option');
    expect(reactRow0.getAttribute('aria-selected')).toBe('true');
    expect(reactRow0.getAttribute('tabindex')).toBe('0');
    expect(reactRow1.getAttribute('tabindex')).toBe('-1');
    expect(reactRow2.getAttribute('aria-disabled')).toBe('true');
    domFireEvent.click(reactRow1);
    domFireEvent.click(reactRow2);
    expect(reactSelected).toEqual(['mem-102']);

    // 3. ComponentSpec dedicated primitives prop with colliding user `components.Surface` (P12 isolation)
    const specSelected = vi.fn();
    const CollidingUserSurface = ({ label }: { label?: string }) =>
      createElement('div', { 'data-testid': 'colliding-user-surface' }, label ?? 'USER');

    const hostProps = CreateComponentSpecPrimitiveHostProps<WorkspaceOrgDirectoryData, WorkspaceDirectoryUserComponents>({
      Data: {
        Organization: WORKSPACE_PARITY_FIXTURE.Organization,
        Memberships: WORKSPACE_PARITY_FIXTURE.Memberships,
        SelectedMemberId: WORKSPACE_PARITY_FIXTURE.SelectedMemberId,
        OnSelectMember: specSelected,
      },
      Components: {
        RoleBadge: DefaultUserRoleBadge,
        Surface: CollidingUserSurface,
      },
    });

    const specView = renderReact(createElement(WorkspaceOrgDirectorySpecComponent, hostProps));
    expect(specView.queryByTestId('colliding-user-surface')).toBeNull();
    const specRow1 = specView.container.querySelector('#spec-row-mem-102') as HTMLElement;
    expect(specRow1.getAttribute('role')).toBe('option');
    expect(specRow1.getAttribute('tabindex')).toBe('-1');
    domFireEvent.click(specRow1);
    expect(specSelected).toHaveBeenCalledWith('mem-102');

    // 4. Core <-> React Native parity check for row metrics & states
    const coreRow = ComputeRowProps({ Interactive: true, ItemRole: 'option', Selected: true, Density: 'sm' });
    const rnRowStyle = ResolveNativeRowStyle({ Interactive: true, ItemRole: 'option', Selected: true, Density: 'sm' });
    expect(coreRow.AriaRole).toBe('option');
    expect(rnRowStyle.minHeight).toBe(32);
  });
});
