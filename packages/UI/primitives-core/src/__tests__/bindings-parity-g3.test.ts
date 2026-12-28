import { Component, signal } from '@angular/core'; // mj-ui-layers-allow: G3 parity test exercises ./angular tracer binding
import { TestBed } from '@angular/core/testing'; // mj-ui-layers-allow: G3 parity test exercises ./angular tracer binding
import { cleanup, fireEvent as domFireEvent, render as renderReact } from '@testing-library/react';
import { createElement } from 'react'; // mj-ui-layers-allow: G3 parity test exercises ./react and ./component-spec tracer bindings
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MJBadgeComponent,
  MJCardBodyDirective,
  MJCardComponent,
  MJCardFooterDirective,
  MJCardHeaderDirective,
  MJIconComponent,
  MJMetricComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJStatTileFooterDirective,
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
import {
  ComputeBadgeProps,
  ComputeCardProps,
  ComputeIconProps,
  ComputeMetricProps,
  ComputeRowProps,
  ComputeStatTileProps,
  ComputeSurfaceProps,
} from '../core/index.js';
import {
  Badge,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Icon,
  Metric,
  Row,
  RowContent,
  RowLeading,
  RowTrailing,
  RovingGroup,
  StatTile,
  Surface,
  SurfaceBody,
  SurfaceFooter,
  SurfaceHeader,
} from '../react/index.js';
import {
  ResolveNativeBadgeStyle,
  ResolveNativeCardStyle,
  ResolveNativeIconProps,
  ResolveNativeMetricStyle,
  ResolveNativeRowStyle,
  ResolveNativeStatTileStyle,
  ResolveNativeSurfaceStyle,
} from '../react-native/index.js';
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

  it('maintains 4-surface parity for Wave 1 primitives (Badge, Metric, Card, StatTile, Icon)', () => {
    @Component({
      standalone: true,
      imports: [
        MJBadgeComponent,
        MJMetricComponent,
        MJCardComponent,
        MJCardHeaderDirective,
        MJCardBodyDirective,
        MJCardFooterDirective,
        MJStatTileComponent,
        MJIconComponent,
      ],
      template: `
        <mj-badge Tone="success" Variant="solid" Size="md" [Dot]="true" Icon="check" [Pill]="true" [Interactive]="true" AriaLabel="Live Status">Live</mj-badge>
        <mj-metric Label="Revenue" [Value]="128400" Unit="USD" FormattedDelta="+14%" Trend="up" Size="sm" Density="xs" Tone="info" />
        <mj-card Level="elevated" Elevation="md" [Interactive]="true" [Selected]="true" Padding="lg" Gap="xs" AriaLabel="Summary Card">
          <div mjCardHeader>Title</div>
          <div mjCardBody>Body</div>
          <div mjCardFooter>Footer</div>
        </mj-card>
        <mj-stat-tile
          [Interactive]="true"
          Size="xs"
          Tone="success"
          Label="Active Users"
          [Value]="412"
          FormattedDelta="+9%"
          Trend="up"
          BadgeText="Realtime"
          IconName="activity"
          [SparklineValues]="[4, 8, 6, 12]"
        />
        <mj-icon Name="check" Size="lg" Tone="success" AriaLabel="Verified" />
      `,
    })
    class AngularWave1ParityHostComponent {}

    const ngFixture = TestBed.createComponent(AngularWave1ParityHostComponent);
    ngFixture.detectChanges();

    const specHostProps = CreateComponentSpecPrimitiveHostProps({ Data: {} });
    const P = specHostProps.primitives;

    const reactView = renderReact(
      createElement(
        'div',
        null,
        createElement(
          Badge,
          {
            'data-testid': 'react-badge',
            Tone: 'success',
            Variant: 'solid',
            Size: 'md',
            Dot: true,
            Icon: 'check',
            Pill: true,
            Interactive: true,
            AriaLabel: 'Live Status',
          },
          'Live',
        ),
        createElement(Metric, {
          'data-testid': 'react-metric',
          Label: 'Revenue',
          Value: 128400,
          Unit: 'USD',
          FormattedDelta: '+14%',
          Trend: 'up',
          Size: 'sm',
          Density: 'xs',
          Tone: 'info',
        }),
        createElement(
          Card,
          {
            'data-testid': 'react-card',
            Level: 'elevated',
            Elevation: 'md',
            Interactive: true,
            Selected: true,
            Padding: 'lg',
            Gap: 'xs',
            AriaLabel: 'Summary Card',
          },
          createElement(CardHeader, null, 'Title'),
          createElement(CardBody, null, 'Body'),
          createElement(CardFooter, null, 'Footer'),
        ),
        createElement(StatTile, {
          'data-testid': 'react-stat-tile',
          Interactive: true,
          Size: 'xs',
          Tone: 'success',
          Label: 'Active Users',
          Value: 412,
          FormattedDelta: '+9%',
          Trend: 'up',
          BadgeText: 'Realtime',
          IconName: 'activity',
          SparklineValues: [4, 8, 6, 12],
        }),
        createElement(Icon, {
          'data-testid': 'react-icon',
          Name: 'check',
          Size: 'lg',
          Tone: 'success',
          AriaLabel: 'Verified',
        }),
        createElement(P.Badge, { 'data-testid': 'spec-badge', Tone: 'success', Variant: 'solid', Size: 'md', Dot: true, Icon: 'check', Pill: true, Interactive: true, AriaLabel: 'Live Status' }, 'Live'),
        createElement(P.Metric, { 'data-testid': 'spec-metric', Label: 'Revenue', Value: 128400, Unit: 'USD', FormattedDelta: '+14%', Trend: 'up', Size: 'sm', Density: 'xs', Tone: 'info' }),
        createElement(P.Card, { 'data-testid': 'spec-card', Level: 'elevated', Elevation: 'md', Interactive: true, Selected: true, Padding: 'lg', Gap: 'xs', AriaLabel: 'Summary Card' }, 'Spec Card'),
        createElement(P.StatTile, { 'data-testid': 'spec-stat-tile', Interactive: true, Size: 'xs', Tone: 'success', Label: 'Active Users', Value: 412, FormattedDelta: '+9%', Trend: 'up', BadgeText: 'Realtime', IconName: 'activity', SparklineValues: [4, 8, 6, 12] }),
        createElement(P.Icon, { 'data-testid': 'spec-icon', Name: 'check', Size: 'lg', Tone: 'success', AriaLabel: 'Verified' }),
      ),
    );

    const expectedBadge = ComputeBadgeProps({ Tone: 'success', Variant: 'solid', Size: 'md', Dot: true, Icon: 'check', Pill: true, Interactive: true, AriaLabel: 'Live Status' });
    const expectedMetric = ComputeMetricProps({ Label: 'Revenue', Value: 128400, Unit: 'USD', FormattedDelta: '+14%', Trend: 'up', Size: 'sm', Density: 'xs', Tone: 'info' });
    const expectedCard = ComputeCardProps({ Level: 'elevated', Elevation: 'md', Interactive: true, Selected: true, Padding: 'lg', Gap: 'xs', AriaLabel: 'Summary Card' });
    const expectedTile = ComputeStatTileProps({ Interactive: true, Size: 'xs', Tone: 'success', Label: 'Active Users', Value: 412, FormattedDelta: '+9%', Trend: 'up', BadgeText: 'Realtime', IconName: 'activity', SparklineValues: [4, 8, 6, 12] });
    const expectedIcon = ComputeIconProps({ Name: 'check', Size: 'lg', Tone: 'success', AriaLabel: 'Verified' });

    const ngBadge = ngFixture.nativeElement.querySelector('mj-badge') as HTMLElement;
    const ngMetric = ngFixture.nativeElement.querySelector('mj-metric') as HTMLElement;
    const ngCard = ngFixture.nativeElement.querySelector('mj-card') as HTMLElement;
    const ngTile = ngFixture.nativeElement.querySelector('mj-stat-tile') as HTMLElement;
    const ngIcon = ngFixture.nativeElement.querySelector('mj-icon[AriaLabel="Verified"]') as HTMLElement;

    for (const [el, exp] of [
      [ngBadge, expectedBadge],
      [reactView.getByTestId('react-badge'), expectedBadge],
      [reactView.getByTestId('spec-badge'), expectedBadge],
      [ngMetric, expectedMetric],
      [reactView.getByTestId('react-metric'), expectedMetric],
      [reactView.getByTestId('spec-metric'), expectedMetric],
      [ngCard, expectedCard],
      [reactView.getByTestId('react-card'), expectedCard],
      [reactView.getByTestId('spec-card'), expectedCard],
      [ngTile, expectedTile],
      [reactView.getByTestId('react-stat-tile'), expectedTile],
      [reactView.getByTestId('spec-stat-tile'), expectedTile],
      [ngIcon, expectedIcon],
      [reactView.getByTestId('react-icon'), expectedIcon],
      [reactView.getByTestId('spec-icon'), expectedIcon],
    ] as const) {
      expect(Array.from(el.classList).sort()).toEqual([...exp.Classes].sort());
      for (const [cssVar, cssVal] of Object.entries(exp.CssVars)) {
        expect(el.style.getPropertyValue(cssVar)).toBe(cssVal);
      }
    }

    expect(ngIcon.getAttribute('role')).toBe('img');
    expect(reactView.getByTestId('react-icon').getAttribute('role')).toBe('img');
    expect(reactView.getByTestId('spec-icon').getAttribute('aria-label')).toBe('Verified');
    // Selected is visual only: aria-pressed comes from Pressed alone, as on mj-row.
    expect(ngCard.classList.contains('is-selected')).toBe(true);
    expect(ngCard.hasAttribute('aria-pressed')).toBe(false);
    expect(reactView.getByTestId('react-card').hasAttribute('aria-pressed')).toBe(false);

    // React Native parity checks
    expect(ResolveNativeBadgeStyle({ Tone: 'success', Variant: 'solid', Size: 'md', Pill: true }).ContainerStyle.borderRadius).toBe(9999);
    expect(ResolveNativeMetricStyle({ Size: 'sm', Density: 'xs', Trend: 'up' }).ContainerStyle.minHeight).toBe(28);
    expect(ResolveNativeCardStyle({ Level: 'sunken', Selected: true }).borderColor).not.toBe('rgb(0, 118, 182)');
    expect(ResolveNativeStatTileStyle({ Size: 'xs', CoarsePointer: true }).minHeight).toBe(44);
    expect(ResolveNativeIconProps({ Name: 'check', Size: 'lg', AriaLabel: 'Verified' }).SizePx).toBe(24);
  });
});

@Component({
  standalone: true,
  imports: [MJCardComponent, MJStatTileComponent, MJStatTileFooterDirective],
  template: `
    <mj-card [Interactive]="interactive()" [Disabled]="disabled()" (AfterActivate)="activations.push('mj-card')">
      <button type="button">Nested</button>
    </mj-card>
    <mj-stat-tile
      Label="Saved Views"
      [Value]="4"
      [Interactive]="interactive()"
      [Disabled]="disabled()"
      (AfterActivate)="activations.push('mj-stat-tile')"
    >
      <div mjStatTileFooter><button type="button">Nested</button></div>
    </mj-stat-tile>
  `,
})
class AngularKeyboardHostComponent {
  public readonly interactive = signal(true);
  public readonly disabled = signal(false);
  public readonly activations: string[] = [];
}

/** Dispatches a cancelable key event and reports whether a handler prevented its default action. */
function pressKey(
  target: HTMLElement,
  type: 'keydown' | 'keyup',
  key: string,
  modifiers: KeyboardEventInit = {},
): boolean {
  const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe.each(['mj-card', 'mj-stat-tile'])('Angular %s keyboard activation', (selector) => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function setup(state: { interactive?: boolean; disabled?: boolean } = {}) {
    const fixture = TestBed.createComponent(AngularKeyboardHostComponent);
    fixture.componentInstance.interactive.set(state.interactive ?? true);
    fixture.componentInstance.disabled.set(state.disabled ?? false);
    fixture.detectChanges();
    const host = fixture.nativeElement.querySelector(selector) as HTMLElement;
    const nested = host.querySelector('button') as HTMLButtonElement;
    return { host, nested, activations: fixture.componentInstance.activations };
  }

  it('prevents the page scroll on Space keydown and activates once on keyup', () => {
    const { host, activations } = setup();
    expect(pressKey(host, 'keydown', ' ')).toBe(true);
    expect(activations).toEqual([]);
    pressKey(host, 'keyup', ' ');
    expect(activations).toEqual([selector]);
  });

  it('activates on Enter keydown', () => {
    const { host, activations } = setup();
    expect(pressKey(host, 'keydown', 'Enter')).toBe(true);
    expect(activations).toEqual([selector]);
  });

  it.each([
    ['passive', { interactive: false }],
    ['disabled', { disabled: true }],
  ])('leaves Space alone when %s', (_name, state) => {
    const { host, activations } = setup(state);
    expect(pressKey(host, 'keydown', ' ')).toBe(false);
    expect(pressKey(host, 'keyup', ' ')).toBe(false);
    expect(activations).toEqual([]);
  });

  it('leaves Space and Enter on a nested control to that control', () => {
    const { nested, activations } = setup();
    expect(pressKey(nested, 'keydown', ' ')).toBe(false);
    expect(pressKey(nested, 'keyup', ' ')).toBe(false);
    expect(pressKey(nested, 'keydown', 'Enter')).toBe(false);
    expect(activations).toEqual([]);
  });

  it('leaves Enter with a modifier key to the browser', () => {
    const { host, activations } = setup();
    expect(pressKey(host, 'keydown', 'Enter', { metaKey: true })).toBe(false);
    expect(pressKey(host, 'keydown', 'Enter', { ctrlKey: true })).toBe(false);
    expect(activations).toEqual([]);
  });
});

describe.each(['Card', 'StatTile'] as const)('React %s keyboard activation', (name) => {
  afterEach(() => {
    cleanup();
  });

  function setup(state: { Interactive?: boolean; Disabled?: boolean } = {}) {
    const activations: string[] = [];
    const props = {
      'data-testid': 'host',
      Interactive: state.Interactive ?? true,
      Disabled: state.Disabled ?? false,
      OnAfterActivate: () => activations.push(name),
    };
    const nestedButton = createElement('button', { type: 'button', onClick: (event: { stopPropagation(): void }) => event.stopPropagation() }, 'Nested');
    const view = renderReact(
      name === 'Card'
        ? createElement(Card, props, nestedButton)
        : createElement(StatTile, { ...props, Label: 'Saved Views', Value: 4, FooterSlot: nestedButton }),
    );
    const host = view.getByTestId('host');
    return { host, nested: host.querySelector('button') as HTMLButtonElement, activations };
  }

  it('prevents the page scroll on Space keydown and activates once on keyup', () => {
    const { host, activations } = setup();
    expect(pressKey(host, 'keydown', ' ')).toBe(true);
    expect(activations).toEqual([]);
    pressKey(host, 'keyup', ' ');
    expect(activations).toEqual([name]);
  });

  it('activates on Enter keydown', () => {
    const { host, activations } = setup();
    expect(pressKey(host, 'keydown', 'Enter')).toBe(true);
    expect(activations).toEqual([name]);
  });

  it.each([
    ['passive', { Interactive: false }],
    ['disabled', { Disabled: true }],
  ])('leaves Space alone when %s', (_name, state) => {
    const { host, activations } = setup(state);
    expect(pressKey(host, 'keydown', ' ')).toBe(false);
    expect(pressKey(host, 'keyup', ' ')).toBe(false);
    expect(activations).toEqual([]);
  });

  it('leaves Space and Enter on a nested control to that control', () => {
    const { nested, activations } = setup();
    expect(pressKey(nested, 'keydown', ' ')).toBe(false);
    expect(pressKey(nested, 'keyup', ' ')).toBe(false);
    expect(pressKey(nested, 'keydown', 'Enter')).toBe(false);
    expect(activations).toEqual([]);
  });

  it('leaves Enter with a modifier key to the browser', () => {
    const { host, activations } = setup();
    expect(pressKey(host, 'keydown', 'Enter', { metaKey: true })).toBe(false);
    expect(pressKey(host, 'keydown', 'Enter', { ctrlKey: true })).toBe(false);
    expect(activations).toEqual([]);
  });
});

@Component({
  standalone: true,
  imports: [MJCardComponent, MJStatTileComponent],
  template: `
    <mj-card id="ng-card-unset" Interactive />
    <mj-card id="ng-card-bound" Interactive [Pressed]="pressed()" />
    <mj-stat-tile id="ng-tile-unset" Interactive Label="Saved Views" [Value]="4" />
    <mj-stat-tile id="ng-tile-bound" Interactive Label="Saved Views" [Value]="4" [Pressed]="pressed()" />
  `,
})
class AngularPressedStateHostComponent {
  public readonly pressed = signal(false);
}

describe('Interactive card and stat-tile pressed state', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function expectPressedState(unset: HTMLElement, bound: HTMLElement, pressed: boolean): void {
    expect(unset.getAttribute('role')).toBe('button');
    expect(unset.hasAttribute('aria-pressed')).toBe(false);
    expect(bound.getAttribute('aria-pressed')).toBe(String(pressed));
    expect(bound.classList.contains('is-selected')).toBe(pressed);
  }

  it.each(['card', 'tile'])('Angular %s is a plain button until Pressed is bound', (kind) => {
    const fixture = TestBed.createComponent(AngularPressedStateHostComponent);
    const find = (suffix: string) => fixture.nativeElement.querySelector(`#ng-${kind}-${suffix}`) as HTMLElement;
    for (const pressed of [false, true]) {
      fixture.componentInstance.pressed.set(pressed);
      fixture.detectChanges();
      expectPressedState(find('unset'), find('bound'), pressed);
    }
  });

  it.each([false, true])('React card and stat-tile are plain buttons until Pressed is set (%s)', (pressed) => {
    const view = renderReact(
      createElement(
        'div',
        null,
        createElement(Card, { 'data-testid': 'card-unset', Interactive: true }),
        createElement(Card, { 'data-testid': 'card-bound', Interactive: true, Pressed: pressed }),
        createElement(StatTile, { 'data-testid': 'tile-unset', Interactive: true, Label: 'Views', Value: 4 }),
        createElement(StatTile, { 'data-testid': 'tile-bound', Interactive: true, Label: 'Views', Value: 4, Pressed: pressed }),
      ),
    );
    expectPressedState(view.getByTestId('card-unset'), view.getByTestId('card-bound'), pressed);
    expectPressedState(view.getByTestId('tile-unset'), view.getByTestId('tile-bound'), pressed);
    view.unmount();
  });
});
