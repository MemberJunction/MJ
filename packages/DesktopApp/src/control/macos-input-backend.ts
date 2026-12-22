/**
 * @fileoverview macOS native desktop input & accessibility backend using Electron's
 * `systemPreferences.isTrustedAccessibilityClient` plus JXA (`osascript -l JavaScript`)
 * bridging `AppKit` / `CoreGraphics` (`CGEvent`, `CGWindowListCopyWindowInfo`) / `AXUIElement`.
 *
 * Strictly fails closed (`DesktopControlPermissionError`) when Accessibility TCC permission
 * is not granted.
 */

import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
    DesktopPlatform,
    ElectronScreenHost,
    ElectronSystemPreferencesHost,
} from '../contracts/electron-host.js';
import {
    DesktopControlPermissionError,
    type DesktopAccessibilityNode,
    type DesktopActiveWindowInfo,
    type DesktopCaptureDisplayTarget,
    type DesktopControlCommandRunner,
    type DesktopCursorPoint,
    type DesktopMouseButton,
    type INativeDesktopInputBackend,
} from './desktop-control-contracts.js';
import {
    DEFAULT_AX_MAX_DEPTH,
    NodeProcessCommandRunner,
    ParseAccessibilityNodeJson,
    ParseActiveWindowJson,
    ParseCursorPointJson,
    ParseVisibleWindowsJson,
    SanitizeKeyIdentifier,
} from './command-runner.js';

/** Configuration constructing {@link MacOSDesktopInputBackend}. */
export interface MacOSDesktopInputBackendConfig {
    readonly SystemPreferencesHost?: ElectronSystemPreferencesHost;
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
    readonly ReadFileBytes?: (filePath: string) => Promise<Uint8Array>;
    readonly UnlinkFile?: (filePath: string) => Promise<void>;
}

/**
 * macOS native desktop input & accessibility backend.
 * Strictly fails closed when Accessibility TCC permission is not granted.
 */
export class MacOSDesktopInputBackend implements INativeDesktopInputBackend {
    public readonly Platform: DesktopPlatform = 'darwin';
    private readonly sysPrefs?: ElectronSystemPreferencesHost;
    private readonly screenHost?: ElectronScreenHost;
    private readonly runner: DesktopControlCommandRunner;
    private readonly readFileBytes: (filePath: string) => Promise<Uint8Array>;
    private readonly unlinkFile: (filePath: string) => Promise<void>;
    private readonly useCustomUnlink: boolean;

    public constructor(options: MacOSDesktopInputBackendConfig = {}) {
        this.sysPrefs = options.SystemPreferencesHost;
        this.screenHost = options.ScreenHost;
        this.runner = options.CommandRunner ?? new NodeProcessCommandRunner();
        this.readFileBytes = options.ReadFileBytes ?? (async (p) => new Uint8Array(await readFile(p)));
        this.useCustomUnlink = options.UnlinkFile !== undefined;
        this.unlinkFile = options.UnlinkFile ?? (async (p) => unlink(p));
    }

    public async CheckAccessibilityPermission(): Promise<boolean> {
        if (!this.sysPrefs?.IsTrustedAccessibilityClient) {
            return false;
        }
        return this.sysPrefs.IsTrustedAccessibilityClient(false) === true;
    }

    public async RequestAccessibilityPermission(): Promise<boolean> {
        if (!this.sysPrefs?.IsTrustedAccessibilityClient) {
            return false;
        }
        return this.sysPrefs.IsTrustedAccessibilityClient(true) === true;
    }

    public async GetActiveWindowInfo(): Promise<DesktopActiveWindowInfo> {
        await this.assertAccessibilityGranted();
        const res = await this.runner.Run('osascript', ['-l', 'JavaScript', '-e', MACOS_ACTIVE_WINDOW_JXA]);
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `macOS active window inspection failed: ${res.Stderr.trim() || 'unknown error'}`,
                'os_backend_error'
            );
        }
        return ParseActiveWindowJson(res.Stdout);
    }

    public async GetVisibleWindows(): Promise<readonly DesktopActiveWindowInfo[]> {
        await this.assertAccessibilityGranted();
        const res = await this.runner.Run('osascript', ['-l', 'JavaScript', '-e', MACOS_VISIBLE_WINDOWS_JXA]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return [];
        }
        return ParseVisibleWindowsJson(res.Stdout);
    }

    public async GetTargetAtPoint(x: number, y: number): Promise<DesktopActiveWindowInfo | null> {
        await this.assertAccessibilityGranted();
        const res = await this.runner.Run('osascript', [
            '-l',
            'JavaScript',
            '-e',
            MACOS_TARGET_AT_POINT_JXA,
            String(Math.round(x)),
            String(Math.round(y)),
        ]);
        if (res.ExitCode !== 0 || !res.Stdout.trim() || res.Stdout.trim() === 'null') {
            return null;
        }
        try {
            return ParseActiveWindowJson(res.Stdout);
        } catch {
            return null;
        }
    }

    public async GetAccessibilityTree(maxDepth: number = DEFAULT_AX_MAX_DEPTH): Promise<DesktopAccessibilityNode | null> {
        await this.assertAccessibilityGranted();
        const boundedDepth = Math.min(12, Math.max(1, Math.floor(maxDepth)));
        const res = await this.runner.Run('osascript', [
            '-l',
            'JavaScript',
            '-e',
            MACOS_AX_TREE_JXA,
            String(boundedDepth),
        ]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return null;
        }
        return ParseAccessibilityNodeJson(res.Stdout);
    }

    public async CaptureScreenSnapshot(target?: DesktopCaptureDisplayTarget): Promise<string> {
        await this.assertAccessibilityGranted();
        const tmpDir = await mkdtemp(join(tmpdir(), 'mj-desktop-ctrl-'));
        const tmpPath = join(tmpDir, 'snapshot.png');
        try {
            const captureArgs: string[] = ['-x', '-t', 'png'];
            if (target) {
                const { X, Y, Width, Height } = target.Bounds;
                if (
                    !Number.isFinite(X) ||
                    !Number.isFinite(Y) ||
                    !Number.isFinite(Width) ||
                    !Number.isFinite(Height) ||
                    Width <= 0 ||
                    Height <= 0
                ) {
                    throw new DesktopControlPermissionError(
                        'Invalid shared display geometry for macOS screen capture.',
                        'invalid_display_geometry'
                    );
                }
                captureArgs.push('-R', `${Math.round(X)},${Math.round(Y)},${Math.round(Width)},${Math.round(Height)}`);
            }
            captureArgs.push(tmpPath);
            const res = await this.runner.Run('screencapture', captureArgs);
            if (res.ExitCode !== 0) {
                throw new DesktopControlPermissionError(
                    `macOS screencapture failed: ${res.Stderr.trim() || 'permission required'}`,
                    'screen_capture_failed'
                );
            }
            const bytes = await this.readFileBytes(tmpPath);
            return Buffer.from(bytes).toString('base64');
        } finally {
            if (this.useCustomUnlink) {
                await this.unlinkFile(tmpPath).catch(() => undefined);
            }
            await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
        }
    }

    public async GetCursorPosition(): Promise<DesktopCursorPoint | null> {
        const fromScreen = this.screenHost?.GetCursorScreenPoint?.();
        if (fromScreen) {
            return fromScreen;
        }
        const res = await this.runner.Run('osascript', ['-l', 'JavaScript', '-e', MACOS_CURSOR_POS_JXA]);
        if (res.ExitCode !== 0) {
            return null;
        }
        return ParseCursorPointJson(res.Stdout);
    }

    public async MoveMouse(x: number, y: number): Promise<void> {
        await this.assertAccessibilityGranted();
        await this.runJxaInput(MACOS_MOUSE_JXA, ['move', String(Math.round(x)), String(Math.round(y)), 'left']);
    }

    public async Click(x: number, y: number, button: DesktopMouseButton = 'left'): Promise<void> {
        await this.assertAccessibilityGranted();
        await this.runJxaInput(MACOS_MOUSE_JXA, ['click', String(Math.round(x)), String(Math.round(y)), button]);
    }

    public async DoubleClick(x: number, y: number, button: DesktopMouseButton = 'left'): Promise<void> {
        await this.assertAccessibilityGranted();
        await this.runJxaInput(MACOS_MOUSE_JXA, ['doubleClick', String(Math.round(x)), String(Math.round(y)), button]);
    }

    public async Drag(
        fromX: number,
        fromY: number,
        toX: number,
        toY: number,
        button: DesktopMouseButton = 'left'
    ): Promise<void> {
        await this.assertAccessibilityGranted();
        await this.runJxaInput(MACOS_MOUSE_JXA, [
            'drag',
            String(Math.round(fromX)),
            String(Math.round(fromY)),
            button,
            String(Math.round(toX)),
            String(Math.round(toY)),
        ]);
    }

    public async Scroll(deltaX: number, deltaY: number, x?: number, y?: number): Promise<void> {
        await this.assertAccessibilityGranted();
        await this.runJxaInput(MACOS_SCROLL_JXA, [
            String(Math.round(deltaX)),
            String(Math.round(deltaY)),
            x !== undefined ? String(Math.round(x)) : '',
            y !== undefined ? String(Math.round(y)) : '',
        ]);
    }

    public async TypeText(text: string): Promise<void> {
        await this.assertAccessibilityGranted();
        const res = await this.runner.Run('osascript', ['-l', 'JavaScript', '-e', MACOS_TYPE_TEXT_JXA], {
            Input: text,
        });
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `macOS text input failed: ${res.Stderr.trim() || 'CGEvent error'}`,
                'os_input_failed'
            );
        }
    }

    public async KeyPress(key: string, modifiers: readonly string[] = []): Promise<void> {
        await this.assertAccessibilityGranted();
        const cleanKey = SanitizeKeyIdentifier(key);
        const cleanMods = modifiers.map(SanitizeKeyIdentifier).filter(Boolean).join(',');
        await this.runJxaInput(MACOS_KEYPRESS_JXA, [cleanKey, cleanMods]);
    }

    private async assertAccessibilityGranted(): Promise<void> {
        const trusted = await this.CheckAccessibilityPermission();
        if (!trusted) {
            throw new DesktopControlPermissionError(
                'macOS Accessibility permission is not granted. Enable accessibility access in System Settings before controlling the desktop.',
                'accessibility_permission_denied'
            );
        }
    }

    private async runJxaInput(script: string, args: readonly string[]): Promise<void> {
        const res = await this.runner.Run('osascript', ['-l', 'JavaScript', '-e', script, ...args]);
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `macOS CGEvent input failed: ${res.Stderr.trim() || 'unknown error'}`,
                'os_input_failed'
            );
        }
    }
}

// ─── Embedded macOS JXA Helper Scripts (Zero Shell Interpolation) ────────────

const MACOS_ACTIVE_WINDOW_JXA = `
ObjC.import('AppKit');
const ws = $.NSWorkspace.sharedWorkspace;
const front = ws.frontmostApplication;
const appName = front ? ObjC.unwrap(front.localizedName) : '';
const bundleId = front ? ObjC.unwrap(front.bundleIdentifier) : '';
const pid = front ? Number(front.processIdentifier) : 0;
let windowTitle = '';
let focusedRole = '';
let focusedSubrole = '';
let focusedLabel = '';
let isPwd = false;
let bounds = undefined;
try {
  const se = Application('System Events');
  const proc = se.applicationProcesses.whose({ unixId: pid })[0];
  if (proc && proc.windows.length > 0) {
    const win = proc.windows[0];
    windowTitle = String(win.name() || '');
    try {
      const pos = win.position();
      const sz = win.size();
      if (pos && sz && sz[0] > 0 && sz[1] > 0) {
        bounds = { X: Number(pos[0]), Y: Number(pos[1]), Width: Number(sz[0]), Height: Number(sz[1]) };
      }
    } catch (e) {}
  }
  const focused = proc.attributes.byName('AXFocusedUIElement').value();
  if (focused) {
    focusedRole = String(focused.role() || '');
    try { focusedSubrole = String(focused.subrole() || ''); } catch (e) {}
    try { focusedLabel = String(focused.title() || focused.description() || ''); } catch (e) {}
    isPwd = focusedSubrole === 'AXSecureTextField' || focusedRole === 'AXSecureTextField';
  }
} catch (e) {}
JSON.stringify({
  AppName: appName || '',
  BundleId: bundleId || '',
  ProcessName: appName || '',
  ProcessId: pid,
  WindowTitle: windowTitle || '',
  IsSecureDesktop: bundleId === 'com.apple.SecurityAgent' || bundleId === 'com.apple.authorizationhost',
  FocusedElementRole: focusedRole,
  FocusedElementSubrole: focusedSubrole,
  FocusedElementLabel: focusedLabel,
  IsFocusedElementPassword: isPwd,
  Bounds: bounds
});
`.trim();

const MACOS_VISIBLE_WINDOWS_JXA = `
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
const list = ObjC.deepUnwrap(
  $.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
    $.kCGNullWindowID
  )
) || [];
const out = [];
for (let i = 0; i < list.length; i++) {
  const w = list[i];
  const layer = Number(w.kCGWindowLayer || 0);
  if (layer !== 0) continue;
  const b = w.kCGWindowBounds || {};
  const width = Number(b.Width || 0);
  const height = Number(b.Height || 0);
  if (width <= 1 || height <= 1) continue;
  const pid = Number(w.kCGWindowOwnerPID || 0);
  const ownerName = String(w.kCGWindowOwnerName || '');
  const title = String(w.kCGWindowName || '');
  let bundleId = '';
  try {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && app.bundleIdentifier) bundleId = String(ObjC.unwrap(app.bundleIdentifier) || '');
  } catch (e) {}
  out.push({
    AppName: ownerName,
    BundleId: bundleId,
    ProcessName: ownerName,
    ProcessId: pid,
    WindowTitle: title,
    IsSecureDesktop: bundleId === 'com.apple.SecurityAgent' || bundleId === 'com.apple.authorizationhost',
    Bounds: { X: Number(b.X || 0), Y: Number(b.Y || 0), Width: width, Height: height }
  });
}
JSON.stringify(out);
`.trim();

const MACOS_TARGET_AT_POINT_JXA = `
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
function run(argv) {
  const px = Number(argv[0] || 0);
  const py = Number(argv[1] || 0);
  const list = ObjC.deepUnwrap(
    $.CGWindowListCopyWindowInfo(
      $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
      $.kCGNullWindowID
    )
  ) || [];
  let hitWin = null;
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (Number(w.kCGWindowLayer || 0) !== 0) continue;
    const b = w.kCGWindowBounds || {};
    const wx = Number(b.X || 0), wy = Number(b.Y || 0), ww = Number(b.Width || 0), wh = Number(b.Height || 0);
    if (ww <= 1 || wh <= 1) continue;
    if (px >= wx && px <= wx + ww && py >= wy && py <= wy + wh) {
      hitWin = { w: w, bounds: { X: wx, Y: wy, Width: ww, Height: wh } };
      break;
    }
  }
  if (!hitWin) return 'null';
  const pid = Number(hitWin.w.kCGWindowOwnerPID || 0);
  const ownerName = String(hitWin.w.kCGWindowOwnerName || '');
  const title = String(hitWin.w.kCGWindowName || '');
  let bundleId = '';
  try {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && app.bundleIdentifier) bundleId = String(ObjC.unwrap(app.bundleIdentifier) || '');
  } catch (e) {}
  let role = '';
  let subrole = '';
  let label = '';
  let isPwd = false;
  try {
    const se = Application('System Events');
    const proc = se.applicationProcesses.whose({ unixId: pid })[0];
    if (proc && proc.windows.length > 0) {
      function hitTest(el, depth) {
        if (depth > 5) return null;
        let hit = null;
        try {
          const ui = el.uiElements();
          for (let j = 0; j < Math.min(ui.length, 48); j++) {
            const child = ui[j];
            try {
              const pos = child.position();
              const sz = child.size();
              if (pos && sz && px >= pos[0] && px <= pos[0] + sz[0] && py >= pos[1] && py <= pos[1] + sz[1]) {
                hit = hitTest(child, depth + 1) || child;
              }
            } catch (e) {}
          }
        } catch (e) {}
        return hit;
      }
      const deep = hitTest(proc.windows[0], 0);
      if (deep) {
        try { role = String(deep.role() || ''); } catch (e) {}
        try { subrole = String(deep.subrole() || ''); } catch (e) {}
        try { label = String(deep.title() || deep.description() || deep.name() || ''); } catch (e) {}
        isPwd = subrole === 'AXSecureTextField' || role === 'AXSecureTextField';
      }
    }
  } catch (e) {}
  return JSON.stringify({
    AppName: ownerName,
    BundleId: bundleId,
    ProcessName: ownerName,
    ProcessId: pid,
    WindowTitle: title,
    IsSecureDesktop: bundleId === 'com.apple.SecurityAgent' || bundleId === 'com.apple.authorizationhost',
    FocusedElementRole: role,
    FocusedElementSubrole: subrole,
    FocusedElementLabel: label,
    IsFocusedElementPassword: isPwd,
    Bounds: hitWin.bounds
  });
}
`.trim();

const MACOS_AX_TREE_JXA = `
function run(argv) {
  const maxDepth = Math.min(12, Math.max(1, parseInt(argv[0] || '4', 10) || 4));
  const maxNodes = 240;
  const maxChildrenPerNode = 48;
  const deadlineMs = Date.now() + 140;
  const se = Application('System Events');
  const front = se.applicationProcesses.whose({ frontmost: true })[0];
  if (!front || front.windows.length === 0) return 'null';
  const valueRoles = {
    AXRadioButton: 1, AXCheckBox: 1, AXPopUpButton: 1, AXSlider: 1,
    AXSwitch: 1, AXTab: 1, AXComboBox: 1, AXMenuButton: 1,
    AXDisclosureTriangle: 1, AXIncrementor: 1, AXColorWell: 1
  };
  function readNode(el) {
    let props = null;
    try { props = el.properties(); } catch (e) {}
    let role = 'AXUnknown';
    let subrole = '';
    let title = '';
    let desc = '';
    let elName = '';
    let help = '';
    let pos = null;
    let sz = null;
    let enabled = undefined;
    let focused = undefined;
    let selected = undefined;
    let rawVal = undefined;
    if (props) {
      if (props.role) role = String(props.role);
      if (props.subrole) subrole = String(props.subrole);
      if (props.title) title = String(props.title);
      if (props.description) desc = String(props.description);
      if (props.name) elName = String(props.name);
      if (props.help) help = String(props.help);
      if (props.position) pos = props.position;
      if (props.size) sz = props.size;
      if (typeof props.enabled === 'boolean') enabled = props.enabled;
      if (typeof props.focused === 'boolean') focused = props.focused;
      if (typeof props.selected === 'boolean') selected = props.selected;
      rawVal = props.value;
    } else {
      try { role = String(el.role() || 'AXUnknown'); } catch (e) {}
      try { subrole = String(el.subrole() || ''); } catch (e) {}
      try { title = String(el.title() || ''); } catch (e) {}
      try { desc = String(el.description() || ''); } catch (e) {}
      try { pos = el.position(); } catch (e) {}
      try { sz = el.size(); } catch (e) {}
    }
    const isPwd = subrole === 'AXSecureTextField' || role === 'AXSecureTextField';
    const primaryName = title || desc || elName || help;
    const secondaryDesc = desc && desc !== primaryName ? desc : (help && help !== primaryName ? help : '');
    const node = { Role: role, IsPasswordField: isPwd };
    if (subrole) node.Subrole = subrole;
    if (primaryName) node.Name = primaryName.slice(0, 80);
    if (secondaryDesc && !isPwd) node.Description = secondaryDesc.slice(0, 80);
    if (!isPwd && valueRoles[role] && rawVal !== undefined && rawVal !== null && rawVal !== '') {
      const valStr = String(rawVal).trim();
      if (valStr) node.Value = valStr.slice(0, 60);
    }
    if (enabled !== undefined) node.Enabled = enabled;
    if (focused !== undefined) node.Focused = focused;
    if (selected !== undefined) {
      node.Selected = selected;
    } else if (!isPwd && (role === 'AXRadioButton' || role === 'AXCheckBox' || role === 'AXSwitch') && (rawVal === 1 || rawVal === true)) {
      node.Selected = true;
    }
    if (pos && sz && Number(sz[0]) > 0 && Number(sz[1]) > 0) {
      node.Bounds = {
        X: Math.round(Number(pos[0])),
        Y: Math.round(Number(pos[1])),
        Width: Math.round(Number(sz[0])),
        Height: Math.round(Number(sz[1]))
      };
    }
    return node;
  }
  const rootEl = front.windows[0];
  const rootNode = readNode(rootEl);
  const queue = [{ el: rootEl, node: rootNode, depth: 0 }];
  let visited = 1;
  let qIdx = 0;
  while (qIdx < queue.length && visited < maxNodes && Date.now() < deadlineMs) {
    const cur = queue[qIdx++];
    if (cur.depth >= maxDepth) continue;
    let ui = null;
    try { ui = cur.el.uiElements(); } catch (e) {}
    if (!ui || ui.length === 0) continue;
    const children = [];
    const limit = Math.min(ui.length, maxChildrenPerNode);
    for (let i = 0; i < limit && visited < maxNodes && Date.now() < deadlineMs; i++) {
      const childEl = ui[i];
      const childNode = readNode(childEl);
      children.push(childNode);
      visited++;
      queue.push({ el: childEl, node: childNode, depth: cur.depth + 1 });
    }
    if (children.length > 0) cur.node.Children = children;
  }
  return JSON.stringify(rootNode);
}
`.trim();

const MACOS_CURSOR_POS_JXA = `
ObjC.import('CoreGraphics');
const ev = $.CGEventCreate(null);
const pt = $.CGEventGetLocation(ev);
JSON.stringify({ X: Math.round(pt.x), Y: Math.round(pt.y) });
`.trim();

const MACOS_MOUSE_JXA = `
ObjC.import('CoreGraphics');
function run(argv) {
  const action = argv[0];
  const x = Number(argv[1] || 0);
  const y = Number(argv[2] || 0);
  const btn = argv[3] || 'left';
  const pt = $.CGPointMake(x, y);
  const isRight = btn === 'right';
  const isMid = btn === 'middle';
  const downType = isRight ? $.kCGEventRightMouseDown : isMid ? $.kCGEventOtherMouseDown : $.kCGEventLeftMouseDown;
  const upType = isRight ? $.kCGEventRightMouseUp : isMid ? $.kCGEventOtherMouseUp : $.kCGEventLeftMouseUp;
  const dragType = isRight ? $.kCGEventRightMouseDragged : isMid ? $.kCGEventOtherMouseDragged : $.kCGEventLeftMouseDragged;
  const btnConst = isRight ? $.kCGMouseButtonRight : isMid ? $.kCGMouseButtonCenter : $.kCGMouseButtonLeft;
  if (action === 'move') {
    const ev = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, btnConst);
    $.CGEventPost($.kCGHIDEventTap, ev);
  } else if (action === 'click' || action === 'doubleClick') {
    const count = action === 'doubleClick' ? 2 : 1;
    for (let c = 1; c <= count; c++) {
      const down = $.CGEventCreateMouseEvent(null, downType, pt, btnConst);
      $.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, c);
      $.CGEventPost($.kCGHIDEventTap, down);
      const up = $.CGEventCreateMouseEvent(null, upType, pt, btnConst);
      $.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, c);
      $.CGEventPost($.kCGHIDEventTap, up);
    }
  } else if (action === 'drag') {
    const toPt = $.CGPointMake(Number(argv[4] || x), Number(argv[5] || y));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, downType, pt, btnConst));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, dragType, toPt, btnConst));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, upType, toPt, btnConst));
  }
}
`.trim();

const MACOS_SCROLL_JXA = `
ObjC.import('CoreGraphics');
function run(argv) {
  const dx = Number(argv[0] || 0);
  const dy = Number(argv[1] || 0);
  if (argv[2] !== '' && argv[3] !== '') {
    const pt = $.CGPointMake(Number(argv[2]), Number(argv[3]));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
  }
  const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 2, -dy, -dx);
  $.CGEventPost($.kCGHIDEventTap, ev);
}
`.trim();

const MACOS_TYPE_TEXT_JXA = `
ObjC.import('Foundation');
const stdinData = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(stdinData, $.NSUTF8StringEncoding)) || '';
if (text.length > 0) {
  const se = Application('System Events');
  se.keystroke(text);
}
`.trim();

const MACOS_KEYPRESS_JXA = `
function run(argv) {
  const key = argv[0] || '';
  const mods = (argv[1] || '').split(',').filter(Boolean).map(function(m) {
    const l = m.toLowerCase();
    if (l === 'meta' || l === 'cmd' || l === 'command' || l === 'controlormeta') return 'command down';
    if (l === 'shift') return 'shift down';
    if (l === 'alt' || l === 'option') return 'option down';
    if (l === 'ctrl' || l === 'control') return 'control down';
    return '';
  }).filter(Boolean);
  const se = Application('System Events');
  const keyCodes = { enter: 36, return: 36, tab: 48, escape: 53, esc: 53, backspace: 51, delete: 117, space: 49, arrowup: 126, arrowdown: 125, arrowleft: 123, arrowright: 124 };
  const lower = key.toLowerCase();
  if (lower in keyCodes) {
    se.keyCode(keyCodes[lower], mods.length > 0 ? { using: mods } : {});
  } else if (key.length > 0) {
    se.keystroke(key, mods.length > 0 ? { using: mods } : {});
  }
}
`.trim();
