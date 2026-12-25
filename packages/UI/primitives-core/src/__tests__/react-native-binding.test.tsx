import { Text } from 'react-native'; // mj-ui-layers-allow: tests ./react-native tracer binding
import { fireEvent, render, screen } from '@testing-library/react-native';
import { describe, expect, it, vi } from 'vitest';
import {
  MJBadge,
  MJCard,
  MJCardBody,
  MJCardFooter,
  MJCardHeader,
  MJIcon,
  MJMetric,
  MJRow,
  MJRowContent,
  MJRowLeading,
  MJRowTrailing,
  MJStatTile,
  MJSurface,
  MJSurfaceBody,
  MJSurfaceFooter,
  MJSurfaceHeader,
  ResolveNativeRowStyle,
  ResolveNativeStatTileStyle,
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

  it('renders Wave 1 primitives MJBadge, MJMetric, MJCard, MJStatTile, and MJIcon cleanly without DOM', () => {
    const onTilePress = vi.fn();
    const onBadgePress = vi.fn();

    render(
      <MJCard testID="rn-card" Interactive={true} Selected={true} AriaLabel="KPI Summary Card">
        <MJCardHeader testID="rn-card-header">
          <MJIcon testID="rn-icon" Name="activity" Size="lg" Tone="info" AriaLabel="Activity" />
          <MJBadge testID="rn-badge" Tone="success" Variant="solid" Pill={true} Interactive={true} OnActivated={onBadgePress}>
            Live
          </MJBadge>
        </MJCardHeader>
        <MJCardBody testID="rn-card-body">
          <MJMetric testID="rn-metric" Label="Throughput" Value={980} Unit="req/s" FormattedDelta="+12%" Trend="up" Density="xs" />
          <MJStatTile
            testID="rn-stat-tile"
            Interactive={true}
            Size="xs"
            CoarsePointer={true}
            Label="Errors"
            Value={0}
            BadgeText="Healthy"
            Tone="success"
            OnAfterActivate={onTilePress}
          />
        </MJCardBody>
        <MJCardFooter testID="rn-card-footer">
          <Text>Updated just now</Text>
        </MJCardFooter>
      </MJCard>,
    );

    expect(screen.getByTestId('rn-icon').props.accessibilityRole).toBe('image');
    expect(screen.getByTestId('rn-icon').props.accessibilityLabel).toBe('Activity');
    fireEvent.press(screen.getByTestId('rn-badge'));
    expect(onBadgePress).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByTestId('rn-stat-tile'));
    expect(onTilePress).toHaveBeenCalledTimes(1);

    expect(ResolveNativeStatTileStyle({ Size: 'xs', CoarsePointer: false }).minHeight).toBe(28);
    expect(ResolveNativeStatTileStyle({ Size: 'xs', CoarsePointer: true }).minHeight).toBe(44);
  });
});
