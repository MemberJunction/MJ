import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react'; // mj-ui-layers-allow: tests ./component-spec tracer binding
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateComponentSpecPrimitiveHostProps,
  CreateUIPrimitiveRegistry,
  DefaultUserRoleBadge,
  WorkspaceOrgDirectorySpecComponent,
  type ComponentSpecPrimitiveHostProps,
  type UIPrimitiveRegistry,
  type WorkspaceDirectoryUserComponents,
  type WorkspaceOrgDirectoryData,
} from '../component-spec/index.js';
import { WORKSPACE_PARITY_FIXTURE } from './fixtures/workspace-fixture.js';

describe('ComponentSpec MJ UI Primitives Host Registry & Tracer Wiring', () => {
  afterEach(() => {
    cleanup();
  });

  it('CreateUIPrimitiveRegistry returns the complete host primitive registry', () => {
    const registry: UIPrimitiveRegistry = CreateUIPrimitiveRegistry();
    expect(Object.keys(registry).sort()).toEqual([
      'Badge',
      'Card',
      'CardBody',
      'CardFooter',
      'CardHeader',
      'Icon',
      'Metric',
      'RovingGroup',
      'Row',
      'RowContent',
      'RowLeading',
      'RowTrailing',
      'StatTile',
      'Surface',
      'SurfaceBody',
      'SurfaceFooter',
      'SurfaceHeader',
    ]);
  });

  it('CreateComponentSpecPrimitiveHostProps wires props.primitives cleanly and isolates colliding user components', () => {
    const onSelectMember = vi.fn();
    const onSelectRecord = vi.fn();
    const openEntityRecord = vi.fn();
    const collidingSurface = () => createElement('div', { 'data-testid': 'colliding-surface' }, 'COLLIDED');

    const hostProps: ComponentSpecPrimitiveHostProps<
      WorkspaceOrgDirectoryData,
      WorkspaceDirectoryUserComponents
    > = CreateComponentSpecPrimitiveHostProps({
      Data: {
        Organization: WORKSPACE_PARITY_FIXTURE.Organization,
        Memberships: WORKSPACE_PARITY_FIXTURE.Memberships,
        SelectedMemberId: WORKSPACE_PARITY_FIXTURE.SelectedMemberId,
        OnSelectMember: onSelectMember,
      },
      Components: {
        RoleBadge: DefaultUserRoleBadge,
        Surface: collidingSurface,
      },
      Utilities: {
        OpenEntityRecord: openEntityRecord,
      },
      Callbacks: {
        OnSelectRecord: onSelectRecord,
      },
      ThemeMode: 'dark',
    });

    expect(hostProps.themeMode).toBe('dark');
    expect(hostProps.utilities?.OpenEntityRecord).toBe(openEntityRecord);
    expect(hostProps.primitives.Surface).not.toBe(collidingSurface);
    expect(Object.keys(hostProps).sort()).toEqual([
      'callbacks',
      'components',
      'data',
      'primitives',
      'themeMode',
      'utilities',
    ]);

    const view = render(createElement(WorkspaceOrgDirectorySpecComponent, hostProps));
    expect(view.queryByTestId('colliding-surface')).toBeNull();
    expect(view.container.textContent).toContain(WORKSPACE_PARITY_FIXTURE.Organization.Name);
    expect(view.container.querySelector('#spec-active-members-tile')?.className).toContain('mj-stat-tile');

    const row1 = view.container.querySelector('#spec-row-mem-102') as HTMLElement;
    fireEvent.click(row1);
    expect(onSelectMember).toHaveBeenCalledWith('mem-102');
    expect(onSelectRecord).toHaveBeenCalledWith('MJ: Users', 'mem-102');
  });
});
