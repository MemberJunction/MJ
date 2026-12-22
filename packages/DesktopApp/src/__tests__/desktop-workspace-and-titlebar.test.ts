import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ClampPanelWidth,
  DEFAULT_CONVERSATIONS_WIDTH_PX,
  DEFAULT_RAIL_WIDTH_PX,
  DESKTOP_WORKSPACE_LAYOUT_SETTING_KEY,
  DefaultDesktopWorkspaceLayout,
  MAX_CONVERSATIONS_WIDTH_PX,
  MAX_RAIL_WIDTH_PX,
  MIN_CONVERSATIONS_WIDTH_PX,
  MIN_RAIL_WIDTH_PX,
  ParseDesktopWorkspaceLayout,
  SerializeDesktopWorkspaceLayout,
} from '../../renderer-app/app/desktop-workspace-layout';

const appDir = resolve(__dirname, '../../renderer-app/app');

describe('desktop-workspace-layout helpers', () => {
  it('returns documented default layout state', () => {
    expect(DESKTOP_WORKSPACE_LAYOUT_SETTING_KEY).toBe('desktop.workspace.layout');
    expect(DefaultDesktopWorkspaceLayout()).toEqual({
      RailVisible: true,
      RailWidth: DEFAULT_RAIL_WIDTH_PX,
      ConversationsVisible: true,
      ConversationsWidth: DEFAULT_CONVERSATIONS_WIDTH_PX,
    });
  });

  it('clamps panel widths into bounds and rejects non-finite values', () => {
    expect(ClampPanelWidth(100, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, DEFAULT_RAIL_WIDTH_PX)).toBe(MIN_RAIL_WIDTH_PX);
    expect(ClampPanelWidth(900, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, DEFAULT_RAIL_WIDTH_PX)).toBe(MAX_RAIL_WIDTH_PX);
    expect(ClampPanelWidth(250.6, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, DEFAULT_RAIL_WIDTH_PX)).toBe(251);
    expect(ClampPanelWidth(Number.NaN, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, DEFAULT_RAIL_WIDTH_PX)).toBe(
      DEFAULT_RAIL_WIDTH_PX
    );
    expect(ClampPanelWidth(Number.POSITIVE_INFINITY, MIN_CONVERSATIONS_WIDTH_PX, MAX_CONVERSATIONS_WIDTH_PX, 248)).toBe(
      248
    );
  });

  it('parses valid, partial, and malformed UserInfoEngine JSON gracefully', () => {
    expect(ParseDesktopWorkspaceLayout(undefined)).toEqual(DefaultDesktopWorkspaceLayout());
    expect(ParseDesktopWorkspaceLayout('not-json')).toEqual(DefaultDesktopWorkspaceLayout());
    expect(ParseDesktopWorkspaceLayout('null')).toEqual(DefaultDesktopWorkspaceLayout());

    expect(
      ParseDesktopWorkspaceLayout(
        JSON.stringify({
          RailVisible: false,
          RailWidth: 999,
          ConversationsVisible: true,
          ConversationsWidth: 100,
        })
      )
    ).toEqual({
      RailVisible: false,
      RailWidth: MAX_RAIL_WIDTH_PX,
      ConversationsVisible: true,
      ConversationsWidth: MIN_CONVERSATIONS_WIDTH_PX,
    });

    expect(ParseDesktopWorkspaceLayout(JSON.stringify({ ConversationsVisible: false }))).toEqual({
      RailVisible: true,
      RailWidth: DEFAULT_RAIL_WIDTH_PX,
      ConversationsVisible: false,
      ConversationsWidth: DEFAULT_CONVERSATIONS_WIDTH_PX,
    });
  });

  it('serializes normalized layout values within allowed bounds', () => {
    const serialized = SerializeDesktopWorkspaceLayout({
      RailVisible: false,
      RailWidth: 50,
      ConversationsVisible: true,
      ConversationsWidth: 700,
    });
    expect(JSON.parse(serialized)).toEqual({
      RailVisible: false,
      RailWidth: MIN_RAIL_WIDTH_PX,
      ConversationsVisible: true,
      ConversationsWidth: MAX_CONVERSATIONS_WIDTH_PX,
    });
  });
});

describe('DesktopTitlebarComponent drag & macOS inset contract', () => {
  it('makes empty titlebar areas draggable and scopes no-drag to interactive controls', () => {
    const source = readFileSync(resolve(appDir, 'desktop-titlebar.component.ts'), 'utf8');
    expect(source).toContain('mj-desk-drag-region');
    expect(source).not.toContain('mj-desk-titlebar-left mj-desk-no-drag');
    expect(source).not.toContain('mj-desk-titlebar-right mj-desk-no-drag');
    expect(source).toContain('.mj-desk-titlebar button,');
    expect(source).toContain('.mj-desk-titlebar .mj-desk-win-controls');
    expect(source).toContain('-webkit-app-region: no-drag;');
    expect(source).toContain('padding-left: 78px;');
    expect(source).toContain('text-overflow: ellipsis;');
  });
});

describe('DesktopWorkspaceComponent panel UX & MJ rule compliance', () => {
  it('persists panel state via UserInfoEngine without WebStorage or hardcoded colors', () => {
    const source = readFileSync(resolve(appDir, 'desktop-workspace.component.ts'), 'utf8');
    expect(source).toContain('UserInfoEngine');
    expect(source).not.toContain('localStorage');
    expect(source).not.toContain('sessionStorage');
    expect(source).toContain('data-testid="toggle-rail-btn"');
    expect(source).toContain('data-testid="expand-rail-btn"');
    expect(source).toContain('data-testid="rail-resizer"');
    expect(source).toContain('data-testid="toggle-conversations-btn"');
    expect(source).toContain('data-testid="expand-conversations-btn"');
    expect(source).toContain('data-testid="conversations-resizer"');
    expect(source).toContain('min-height: 0;');
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
