/**
 * @fileoverview Linux native desktop input & accessibility backend detecting X11 (`xdotool` + `wmctrl`)
 * vs Wayland (`ydotool` + AT-SPI), strictly failing closed when the display server or
 * required input utility is unavailable.
 *
 * Security invariants:
 * - Typed text is ALWAYS delivered over stdin (`--file -`), NEVER via CLI `argv`.
 * - Screen snapshots are written to a private `0o700` temporary directory (never decoded as UTF-8
 *   stdout) and unlinked in `finally`.
 */

import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DesktopPlatform, DisplayBounds, ElectronScreenHost } from '../contracts/electron-host.js';
import {
    DesktopControlPermissionError,
    type DesktopAccessibilityNode,
    type DesktopActiveWindowInfo,
    type DesktopControlCommandOptions,
    type DesktopControlCommandRunner,
    type DesktopCursorPoint,
    type DesktopElementValueRequest,
    type DesktopElementValueResult,
    type DesktopMouseButton,
    type INativeDesktopInputBackend,
} from './desktop-control-contracts.js';
import {
    DEFAULT_AX_MAX_DEPTH,
    NodeProcessCommandRunner,
    ParseAccessibilityNodeJson,
    ParseActiveWindowJson,
    ParseVisibleWindowsJson,
    SanitizeKeyIdentifier,
} from './command-runner.js';

/** Detected Linux desktop display server protocol. */
export type LinuxDisplayServer = 'x11' | 'wayland' | 'unknown';

/** Configuration constructing {@link LinuxDesktopInputBackend}. */
export interface LinuxDesktopInputBackendConfig {
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
    readonly Env?: Readonly<Record<string, string | undefined>>;
    readonly ReadFileBytes?: (filePath: string) => Promise<Uint8Array>;
    readonly UnlinkFile?: (filePath: string) => Promise<void>;
}

/**
 * Linux native desktop input & accessibility backend detecting X11 vs Wayland
 * and strictly failing closed when prerequisites are missing.
 */
export class LinuxDesktopInputBackend implements INativeDesktopInputBackend {
    public readonly Platform: DesktopPlatform = 'linux';
    private readonly screenHost?: ElectronScreenHost;
    private readonly runner: DesktopControlCommandRunner;
    private readonly env: Readonly<Record<string, string | undefined>>;
    private readonly readFileBytes: (filePath: string) => Promise<Uint8Array>;
    private readonly unlinkFile: (filePath: string) => Promise<void>;
    private readonly useCustomUnlink: boolean;

    public constructor(options: LinuxDesktopInputBackendConfig = {}) {
        this.screenHost = options.ScreenHost;
        this.runner = options.CommandRunner ?? new NodeProcessCommandRunner();
        this.env = options.Env ?? process.env;
        this.readFileBytes = options.ReadFileBytes ?? (async (p) => new Uint8Array(await readFile(p)));
        this.useCustomUnlink = options.UnlinkFile !== undefined;
        this.unlinkFile = options.UnlinkFile ?? (async (p) => unlink(p));
    }

    /** Detects whether the Linux session is running under X11, Wayland, or headless/unknown. */
    public DetectDisplayServer(): LinuxDisplayServer {
        const sessionType = (this.env['XDG_SESSION_TYPE'] ?? '').trim().toLowerCase();
        if (sessionType === 'wayland' || Boolean(this.env['WAYLAND_DISPLAY'])) {
            return 'wayland';
        }
        if (sessionType === 'x11' || Boolean(this.env['DISPLAY'])) {
            return 'x11';
        }
        return 'unknown';
    }

    public async CheckAccessibilityPermission(): Promise<boolean> {
        const server = this.DetectDisplayServer();
        if (server === 'unknown') {
            return false;
        }
        const tool = server === 'wayland' ? 'ydotool' : 'xdotool';
        const res = await this.runner.Run('which', [tool]);
        return res.ExitCode === 0 && res.Stdout.trim().length > 0;
    }

    public async RequestAccessibilityPermission(): Promise<boolean> {
        return this.CheckAccessibilityPermission();
    }

    public async GetActiveWindowInfo(): Promise<DesktopActiveWindowInfo> {
        const server = this.DetectDisplayServer();
        if (server === 'x11') {
            const nameRes = await this.runner.Run('xdotool', ['getactivewindow', 'getwindowname']);
            const pidRes = await this.runner.Run('xdotool', ['getactivewindow', 'getwindowpid']);
            const pid = Number.parseInt(pidRes.Stdout.trim(), 10);
            let processName = '';
            if (Number.isFinite(pid) && pid > 0) {
                const psRes = await this.runner.Run('ps', ['-p', String(pid), '-o', 'comm=']);
                processName = psRes.Stdout.trim();
            }
            return {
                AppName: processName || 'X11 Window',
                ...(processName ? { ProcessName: processName } : {}),
                ...(Number.isFinite(pid) ? { ProcessId: pid } : {}),
                WindowTitle: nameRes.Stdout.trim(),
                IsSecureDesktop: false,
            };
        }
        const atSpiRes = await this.runner.Run('python3', ['-c', LINUX_ATSPI_ACTIVE_WINDOW_PY]);
        if (atSpiRes.ExitCode === 0 && atSpiRes.Stdout.trim()) {
            return ParseActiveWindowJson(atSpiRes.Stdout);
        }
        throw new DesktopControlPermissionError(
            `Linux active window inspection unavailable on "${server}" session.`,
            'os_backend_unavailable'
        );
    }

    public async GetVisibleWindows(): Promise<readonly DesktopActiveWindowInfo[]> {
        const server = this.DetectDisplayServer();
        if (server === 'x11') {
            const wmctrlRes = await this.runner.Run('wmctrl', ['-lGp']);
            if (wmctrlRes.ExitCode === 0 && wmctrlRes.Stdout.trim()) {
                return this.parseWmctrlVisibleWindows(wmctrlRes.Stdout);
            }
        }
        const atSpiRes = await this.runner.Run('python3', ['-c', LINUX_ATSPI_VISIBLE_WINDOWS_PY]);
        if (atSpiRes.ExitCode === 0 && atSpiRes.Stdout.trim()) {
            return ParseVisibleWindowsJson(atSpiRes.Stdout);
        }
        return [];
    }

    public async GetTargetAtPoint(x: number, y: number): Promise<DesktopActiveWindowInfo | null> {
        const rx = Math.round(x);
        const ry = Math.round(y);
        const atSpiRes = await this.runner.Run('python3', [
            '-c',
            LINUX_ATSPI_TARGET_AT_POINT_PY,
            String(rx),
            String(ry),
        ]);
        if (atSpiRes.ExitCode === 0 && atSpiRes.Stdout.trim() && atSpiRes.Stdout.trim() !== 'null') {
            try {
                return ParseActiveWindowJson(atSpiRes.Stdout);
            } catch {
                // Fall back to visible window geometry match below
            }
        }
        const visible = await this.GetVisibleWindows();
        for (const win of visible) {
            const b = win.Bounds;
            if (b && rx >= b.X && rx <= b.X + b.Width && ry >= b.Y && ry <= b.Y + b.Height) {
                return win;
            }
        }
        return null;
    }

    public async GetAccessibilityTree(maxDepth: number = DEFAULT_AX_MAX_DEPTH): Promise<DesktopAccessibilityNode | null> {
        const boundedDepth = Math.min(8, Math.max(1, Math.floor(maxDepth)));
        const res = await this.runner.Run('python3', ['-c', LINUX_ATSPI_TREE_PY, String(boundedDepth)]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return null;
        }
        return ParseAccessibilityNodeJson(res.Stdout);
    }

    /** Safe cross-platform no-op until native X11/Wayland window relocation is implemented. */
    public async MoveActiveWindowToDisplay(_bounds: DisplayBounds, _excludeProcessId?: number): Promise<boolean> {
        return false;
    }

    /** Safe cross-platform no-op until native AT-SPI Value interface setting is implemented. */
    public async SetElementValue(_request: DesktopElementValueRequest): Promise<DesktopElementValueResult> {
        return { Updated: false };
    }

    public async CaptureScreenSnapshot(): Promise<string> {
        await this.assertLinuxToolAvailable();
        const server = this.DetectDisplayServer();
        const tool = server === 'wayland' ? 'grim' : 'import';
        const tmpDir = await mkdtemp(join(tmpdir(), 'mj-desktop-ctrl-'));
        const tmpPath = join(tmpDir, 'snapshot.png');
        const args = server === 'wayland' ? [tmpPath] : ['-window', 'root', tmpPath];
        try {
            const res = await this.runner.Run(tool, args);
            if (res.ExitCode !== 0) {
                throw new DesktopControlPermissionError(
                    `Linux screenshot tool "${tool}" failed or is not installed.`,
                    'screen_capture_failed'
                );
            }
            const bytes = await this.readFileBytes(tmpPath);
            if (!bytes || bytes.byteLength === 0) {
                throw new DesktopControlPermissionError(
                    `Linux screenshot tool "${tool}" produced an empty PNG file.`,
                    'screen_capture_failed'
                );
            }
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
        if (this.DetectDisplayServer() === 'x11') {
            const res = await this.runner.Run('xdotool', ['getmouselocation', '--shell']);
            if (res.ExitCode === 0) {
                const xMatch = /X=(-?\d+)/.exec(res.Stdout);
                const yMatch = /Y=(-?\d+)/.exec(res.Stdout);
                if (xMatch && yMatch) {
                    return { X: Number(xMatch[1]), Y: Number(yMatch[1]) };
                }
            }
        }
        return null;
    }

    public async MoveMouse(x: number, y: number): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        const args =
            tool === 'ydotool'
                ? ['mousemove', '--absolute', '-x', String(Math.round(x)), '-y', String(Math.round(y))]
                : ['mousemove', '--sync', String(Math.round(x)), String(Math.round(y))];
        await this.execChecked(tool, args);
    }

    public async Click(x: number, y: number, button: DesktopMouseButton = 'left'): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        await this.MoveMouse(x, y);
        const btnCode = mapLinuxMouseButton(tool, button);
        await this.execChecked(tool, ['click', btnCode]);
    }

    public async DoubleClick(x: number, y: number, button: DesktopMouseButton = 'left'): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        await this.MoveMouse(x, y);
        const btnCode = mapLinuxMouseButton(tool, button);
        await this.execChecked(tool, ['click', '--repeat', '2', btnCode]);
    }

    public async Drag(
        fromX: number,
        fromY: number,
        toX: number,
        toY: number,
        button: DesktopMouseButton = 'left'
    ): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        const btnCode = mapLinuxMouseButton(tool, button);
        await this.MoveMouse(fromX, fromY);
        if (tool === 'xdotool') {
            await this.execChecked('xdotool', ['mousedown', btnCode]);
            try {
                await this.MoveMouse(toX, toY);
            } finally {
                await this.execChecked('xdotool', ['mouseup', btnCode]);
            }
        } else {
            const downCode = button === 'right' ? '0x41' : button === 'middle' ? '0x42' : '0x40';
            const upCode = button === 'right' ? '0x81' : button === 'middle' ? '0x82' : '0x80';
            await this.execChecked('ydotool', ['click', downCode]);
            try {
                await this.MoveMouse(toX, toY);
            } finally {
                await this.execChecked('ydotool', ['click', upCode]);
            }
        }
    }

    public async Scroll(_deltaX: number, deltaY: number, x?: number, y?: number): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        if (x !== undefined && y !== undefined) {
            await this.MoveMouse(x, y);
        }
        const clicks = Math.max(1, Math.min(20, Math.round(Math.abs(deltaY) / 100) || 1));
        if (tool === 'xdotool') {
            // X11 convention: button 5 scrolls DOWN, button 4 scrolls UP (matches negative deltaY = down).
            const btn = deltaY < 0 ? '5' : '4';
            await this.execChecked('xdotool', ['click', '--repeat', String(clicks), btn]);
        } else {
            // ydotool --wheel -y: negative scrolls DOWN, positive scrolls UP (matches negative deltaY = down).
            const wheel = deltaY < 0 ? `-${clicks}` : String(clicks);
            await this.execChecked('ydotool', ['mousemove', '--wheel', '-y', wheel]);
        }
    }

    public async TypeText(text: string): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        if (tool === 'xdotool') {
            // Pass text exclusively over stdin (`--file -`) so typed strings never appear in /proc/<pid>/cmdline.
            await this.execChecked('xdotool', ['type', '--clearmodifiers', '--file', '-'], { Input: text });
        } else {
            await this.execChecked('ydotool', ['type', '--file', '-'], { Input: text });
        }
    }

    public async KeyPress(key: string, modifiers: readonly string[] = []): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        const combo = [...modifiers.map(SanitizeKeyIdentifier), SanitizeKeyIdentifier(key)].filter(Boolean).join('+');
        if (!combo) {
            return;
        }
        if (tool === 'xdotool') {
            await this.execChecked('xdotool', ['key', '--clearmodifiers', combo]);
        } else {
            await this.execChecked('ydotool', ['key', combo]);
        }
    }

    private async parseWmctrlVisibleWindows(stdout: string): Promise<DesktopActiveWindowInfo[]> {
        const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
        const windows: DesktopActiveWindowInfo[] = [];
        for (const line of lines) {
            const match = /^0x[0-9a-fA-F]+\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s*(.*)$/.exec(
                line.trim()
            );
            if (!match) {
                continue;
            }
            const pid = Number.parseInt(match[2], 10);
            const x = Number.parseInt(match[3], 10);
            const y = Number.parseInt(match[4], 10);
            const width = Number.parseInt(match[5], 10);
            const height = Number.parseInt(match[6], 10);
            const title = (match[7] ?? '').trim();
            let processName = '';
            if (Number.isFinite(pid) && pid > 0) {
                const psRes = await this.runner.Run('ps', ['-p', String(pid), '-o', 'comm=']);
                processName = psRes.Stdout.trim();
            }
            windows.push({
                AppName: processName || 'X11 Window',
                ...(processName ? { ProcessName: processName } : {}),
                ...(Number.isFinite(pid) && pid > 0 ? { ProcessId: pid } : {}),
                WindowTitle: title,
                IsSecureDesktop: false,
                ...(width > 0 && height > 0 ? { Bounds: { X: x, Y: y, Width: width, Height: height } } : {}),
            });
        }
        return windows;
    }

    private async assertLinuxToolAvailable(): Promise<'xdotool' | 'ydotool'> {
        const server = this.DetectDisplayServer();
        if (server === 'unknown') {
            throw new DesktopControlPermissionError(
                'Linux desktop control unavailable: neither DISPLAY (X11) nor WAYLAND_DISPLAY is active.',
                'linux_display_unavailable'
            );
        }
        const tool = server === 'wayland' ? 'ydotool' : 'xdotool';
        const available = await this.CheckAccessibilityPermission();
        if (!available) {
            throw new DesktopControlPermissionError(
                `Linux desktop control requires "${tool}" for ${server} sessions, which is not installed.`,
                'linux_tool_missing'
            );
        }
        return tool;
    }

    private async execChecked(
        tool: string,
        args: readonly string[],
        options?: DesktopControlCommandOptions
    ): Promise<void> {
        const res = await this.runner.Run(tool, args, options);
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `Linux "${tool}" failed: ${res.Stderr.trim() || 'exit code ' + res.ExitCode}`,
                'os_input_failed'
            );
        }
    }
}

function mapLinuxMouseButton(tool: 'xdotool' | 'ydotool', button: DesktopMouseButton): string {
    if (tool === 'xdotool') {
        return button === 'right' ? '3' : button === 'middle' ? '2' : '1';
    }
    return button === 'right' ? '0xC1' : button === 'middle' ? '0xC2' : '0xC0';
}

// ─── Embedded Linux AT-SPI Helper Scripts (Zero Shell Interpolation) ─────────

const LINUX_ATSPI_ACTIVE_WINDOW_PY = `
import json
try:
    import pyatspi
    desktop = pyatspi.Registry.getDesktop(0)
    for app in desktop:
        for win in app:
            if win.getState().contains(pyatspi.STATE_ACTIVE):
                print(json.dumps({"AppName": app.name, "ProcessName": app.name, "WindowTitle": win.name, "IsSecureDesktop": False}))
                raise SystemExit(0)
except Exception:
    pass
print(json.dumps({"AppName": "", "WindowTitle": "", "IsSecureDesktop": False}))
`.trim();

const LINUX_ATSPI_VISIBLE_WINDOWS_PY = `
import json
out = []
try:
    import pyatspi
    desktop = pyatspi.Registry.getDesktop(0)
    for app in desktop:
        for win in app:
            st = win.getState()
            if st.contains(pyatspi.STATE_SHOWING) and st.contains(pyatspi.STATE_VISIBLE):
                bounds = None
                try:
                    ext = win.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                    if ext.width > 0 and ext.height > 0:
                        bounds = {"X": ext.x, "Y": ext.y, "Width": ext.width, "Height": ext.height}
                except Exception:
                    pass
                out.append({"AppName": app.name or "", "ProcessName": app.name or "", "WindowTitle": win.name or "", "IsSecureDesktop": False, "Bounds": bounds})
except Exception:
    pass
print(json.dumps(out))
`.trim();

const LINUX_ATSPI_TARGET_AT_POINT_PY = `
import json, sys
px = int(sys.argv[1]) if len(sys.argv) > 1 else 0
py = int(sys.argv[2]) if len(sys.argv) > 2 else 0
try:
    import pyatspi
    desktop = pyatspi.Registry.getDesktop(0)
    for app in desktop:
        for win in app:
            st = win.getState()
            if not (st.contains(pyatspi.STATE_SHOWING) and st.contains(pyatspi.STATE_VISIBLE)):
                continue
            comp = win.queryComponent()
            ext = comp.getExtents(pyatspi.DESKTOP_COORDS)
            if px >= ext.x and px <= ext.x + ext.width and py >= ext.y and py <= ext.y + ext.height:
                hit = comp.getAccessibleAtPoint(px, py, pyatspi.DESKTOP_COORDS)
                role = hit.getRoleName() if hit else ""
                label = (hit.name or "") if hit else ""
                print(json.dumps({
                    "AppName": app.name or "",
                    "ProcessName": app.name or "",
                    "WindowTitle": win.name or "",
                    "IsSecureDesktop": False,
                    "FocusedElementRole": role,
                    "FocusedElementLabel": label,
                    "IsFocusedElementPassword": role == "password text",
                    "Bounds": {"X": ext.x, "Y": ext.y, "Width": ext.width, "Height": ext.height}
                }))
                raise SystemExit(0)
except Exception:
    pass
print("null")
`.trim();

const LINUX_ATSPI_TREE_PY = `
import json, sys
max_depth = min(12, max(1, int(sys.argv[1]) if len(sys.argv) > 1 else 4))
budget = [240]
try:
    import pyatspi
    def walk(node, depth):
        role = node.getRoleName()
        st = node.getState()
        item = {
            "Role": role,
            "Name": node.name or "",
            "IsPasswordField": role == "password text",
            "Enabled": bool(st.contains(pyatspi.STATE_ENABLED)),
            "Focused": bool(st.contains(pyatspi.STATE_FOCUSED)),
            "Selected": bool(st.contains(pyatspi.STATE_SELECTED) or st.contains(pyatspi.STATE_CHECKED)),
        }
        try:
            ext = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
            if ext.width > 0 and ext.height > 0:
                item["Bounds"] = {"X": int(ext.x), "Y": int(ext.y), "Width": int(ext.width), "Height": int(ext.height)}
        except Exception:
            pass
        if depth < max_depth and budget[0] > 0:
            children = []
            for i in range(min(node.childCount, 48)):
                if budget[0] <= 0:
                    break
                budget[0] -= 1
                children.append(walk(node[i], depth + 1))
            if children:
                item["Children"] = children
        return item
    desktop = pyatspi.Registry.getDesktop(0)
    for app in desktop:
        for win in app:
            if win.getState().contains(pyatspi.STATE_ACTIVE):
                print(json.dumps(walk(win, 0)))
                raise SystemExit(0)
except Exception:
    pass
print("null")
`.trim();
