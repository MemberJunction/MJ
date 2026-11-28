import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { describe, expect, it, vi } from 'vitest';
import {
  MJRow,
  MJRowContent,
  MJRowLeading,
  MJRowTrailing,
  MJSurface,
  MJSurfaceBody,
  MJSurfaceFooter,
  MJSurfaceHeader,
  ResolveNativeRowStyle,
} from '../react-native/index.js';
import { WORKSPACE_PARITY_FIXTURE } from './fixtures/workspace-fixture.js';

describe('React Native tracer binding (DOM-free)', () => {
  it('runs without DOM globals (window and document are undefined)', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
  });

  it('renders multi-entity workspace fixture using MJSurface and MJRow with ARIA/accessibility parity', () => {
    const onSelect = vi.fn();

    render(
      <MJSurface testID="org-surface" Level={WORKSPACE_PARITY_FIXTURE.SurfaceLevel} Padding="md">
        <MJSurfaceHeader testID="org-header">
          <Text>{WORKSPACE_PARITY_FIXTURE.Organization.Name}</Text>
        </MJSurfaceHeader>
        <MJSurfaceBody testID="org-body">
          <MJSurface testID="sunken-well" Level="sunken" Interactive={true} Selected={true}>
            <Text>Sunken Summary</Text>
          </MJSurface>
          {WORKSPACE_PARITY_FIXTURE.Memberships.map((member) => (
            <MJRow
              key={member.ID}
              testID={`rn-row-${member.ID}`}
              Interactive={true}
              ItemRole="button"
              Selected={member.ID === WORKSPACE_PARITY_FIXTURE.SelectedMemberId}
              Disabled={Boolean(member.Disabled)}
              Tone={member.Tone}
              accessibilityLabel={member.FullName}
              OnAfterSelect={() => onSelect(member.ID)}
            >
              <MJRowLeading>
                <Text>{member.Status}</Text>
              </MJRowLeading>
              <MJRowContent>{member.FullName}</MJRowContent>
              <MJRowTrailing>
                <Text>{member.RoleName}</Text>
              </MJRowTrailing>
            </MJRow>
          ))}
        </MJSurfaceBody>
        <MJSurfaceFooter testID="org-footer">
          <Text>{`${WORKSPACE_PARITY_FIXTURE.Memberships.length} workspace members`}</Text>
        </MJSurfaceFooter>
      </MJSurface>,
    );

    const sunkenWell = screen.getByTestId('sunken-well');
    expect(sunkenWell.props.accessibilityHint).toBe('mj-surface mj-surface-sunken');

    const firstRow = screen.getByTestId('rn-row-mem-101');
    expect(firstRow.props.accessibilityRole).toBe('button');
    expect(firstRow.props.accessibilityHint).toContain('is-selected');
    fireEvent.press(firstRow);
    expect(onSelect).toHaveBeenCalledWith('mem-101');

    const disabledRow = screen.getByTestId('rn-row-mem-103');
    expect(disabledRow.props.accessibilityState?.disabled).toBe(true);
    expect(disabledRow.props.accessibilityHint).toContain('mj-row-disabled');
    fireEvent.press(disabledRow);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('respects cancelable OnBeforeSelect and enforces >= 44px coarse pointer touch height', () => {
    const afterSelect = vi.fn();

    render(
      <MJRow
        testID="cancel-row"
        Interactive={true}
        ItemRole="menuitemradio"
        Selected={true}
        Density="xs"
        CoarsePointer={true}
        OnBeforeSelect={(ev) => {
          ev.Cancel = true;
        }}
        OnAfterSelect={afterSelect}
      >
        <MJRowContent>Cancelable Item</MJRowContent>
      </MJRow>,
    );

    const row = screen.getByTestId('cancel-row');
    expect(row.props.accessibilityRole).toBe('radio');
    expect(row.props.accessibilityState?.checked).toBe(true);
    fireEvent.press(row);
    expect(afterSelect).not.toHaveBeenCalled();

    const xsDesktop = ResolveNativeRowStyle({ Density: 'xs', CoarsePointer: false });
    const xsCoarse = ResolveNativeRowStyle({ Density: 'xs', CoarsePointer: true });
    expect(xsDesktop.minHeight).toBe(28);
    expect(xsCoarse.minHeight).toBe(44);
  });
});
