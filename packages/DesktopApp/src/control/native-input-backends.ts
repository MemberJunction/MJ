/**
 * @fileoverview Native OS accessibility & input backends for macOS, Windows, and Linux.
 *
 * Security & architecture invariants:
 * - Every backend runs OS tools via `execFile` (`shell: false`) with typed argument arrays
 *   and passes typed text over stdin (zero shell interpolation / command injection).
 * - Every backend fails closed (`DesktopControlPermissionError`) when OS accessibility
 *   permissions are missing, UAC / Secure Desktop is active, or required Linux tools are absent.
 * - All OS commands flow through {@link DesktopControlCommandRunner} for deterministic unit testing.
 */

import { execFile } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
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
    type DesktopControlCommandOptions,
    type DesktopControlCommandResult,
    type DesktopControlCommandRunner,
    type DesktopCursorPoint,
    type DesktopMouseButton,
    type INativeDesktopInputBackend,
} from './desktop-control-contracts.js';

const DEFAULT_COMMAND_TIMEOUT_MS = 10_000; // 10s upper bound for OS accessibility/input helper commands
const DEFAULT_AX_MAX_DEPTH = 4; // Bounded accessibility tree traversal depth to avoid runaway OS IPC
const MAX_COMMAND_BUFFER_BYTES = 8 * 1024 * 1024; // 8 MB stdout cap for accessibility tree JSON payloads

/**
 * Production {@link DesktopControlCommandRunner} backed by `node:child_process.execFile`
 * with `shell: false` (never invokes a shell).
 */
export class NodeProcessCommandRunner implements DesktopControlCommandRunner {
    public async Run(
        command: string,
        args: readonly string[],
        options: DesktopControlCommandOptions = {}
    ): Promise<DesktopControlCommandResult> {
        return new Promise((resolveRun) => {
            const child = execFile(
                command,
                [...args],
                {
                    timeout: options.TimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
                    maxBuffer: MAX_COMMAND_BUFFER_BYTES,
                    shell: false,
                    ...(options.Env ? { env: { ...process.env, ...options.Env } } : {}),
                },
                (err, stdout, stderr) => {
                    const exitCode = resolveExitCode(err);
                    resolveRun({
                        ExitCode: exitCode,
                        Stdout: typeof stdout === 'string' ? stdout : '',
                        Stderr: typeof stderr === 'string' ? stderr : err?.message ?? '',
                    });
                }
            );
            if (options.Input !== undefined && child.stdin) {
                child.stdin.write(options.Input);
                child.stdin.end();
            }
        });
    }
}

function resolveExitCode(err: Error | null): number {
    if (!err) {
        return 0;
    }
    const code = Reflect.get(err, 'code');
    if (typeof code === 'number' && Number.isFinite(code)) {
        return code;
    }
    return 1;
}

/** Configuration constructing {@link MacOSDesktopInputBackend}. */
export interface MacOSDesktopInputBackendConfig {
    readonly SystemPreferencesHost?: ElectronSystemPreferencesHost;
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
    readonly ReadFileBytes?: (filePath: string) => Promise<Uint8Array>;
    readonly UnlinkFile?: (filePath: string) => Promise<void>;
}

/**
 * macOS native desktop input & accessibility backend using Electron's
 * `systemPreferences.isTrustedAccessibilityClient` plus JXA (`osascript -l JavaScript`)
 * bridging `AppKit` / `CoreGraphics` (`CGEvent`) / `AXUIElement`.
 * Strictly fails closed when Accessibility TCC permission is not granted.
 */
export class MacOSDesktopInputBackend implements INativeDesktopInputBackend {
    public readonly Platform: DesktopPlatform = 'darwin';
    private readonly sysPrefs?: ElectronSystemPreferencesHost;
    private readonly screenHost?: ElectronScreenHost;
    private readonly runner: DesktopControlCommandRunner;
    private readonly readFileBytes: (filePath: string) => Promise<Uint8Array>;
    private readonly unlinkFile: (filePath: string) => Promise<void>;

    public constructor(options: MacOSDesktopInputBackendConfig = {}) {
        this.sysPrefs = options.SystemPreferencesHost;
        this.screenHost = options.ScreenHost;
        this.runner = options.CommandRunner ?? new NodeProcessCommandRunner();
        this.readFileBytes = options.ReadFileBytes ?? (async (p) => new Uint8Array(await readFile(p)));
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
        return parseActiveWindowJson(res.Stdout);
    }

    public async GetAccessibilityTree(maxDepth: number = DEFAULT_AX_MAX_DEPTH): Promise<DesktopAccessibilityNode | null> {
        await this.assertAccessibilityGranted();
        const boundedDepth = Math.min(8, Math.max(1, Math.floor(maxDepth)));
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
        return parseAccessibilityNodeJson(res.Stdout);
    }

    public async CaptureScreenSnapshot(): Promise<string> {
        await this.assertAccessibilityGranted();
        const tmpPath = join(tmpdir(), `mj-desktop-ctrl-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
        try {
            const res = await this.runner.Run('screencapture', ['-x', '-t', 'png', tmpPath]);
            if (res.ExitCode !== 0) {
                throw new DesktopControlPermissionError(
                    `macOS screencapture failed: ${res.Stderr.trim() || 'permission required'}`,
                    'screen_capture_failed'
                );
            }
            const bytes = await this.readFileBytes(tmpPath);
            return Buffer.from(bytes).toString('base64');
        } finally {
            await this.unlinkFile(tmpPath).catch(() => undefined);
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
        return parseCursorPointJson(res.Stdout);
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
        const cleanKey = sanitizeKeyIdentifier(key);
        const cleanMods = modifiers.map(sanitizeKeyIdentifier).filter(Boolean).join(',');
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

/** Configuration constructing {@link WindowsDesktopInputBackend}. */
export interface WindowsDesktopInputBackendConfig {
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
}

/**
 * Windows native desktop input & accessibility backend using PowerShell + Win32 P/Invoke
 * (`user32.dll` `SendInput` / `OpenInputDesktop`) and `UIAutomationClient`.
 * Fails closed whenever UAC / Secure Desktop is active.
 */
export class WindowsDesktopInputBackend implements INativeDesktopInputBackend {
    public readonly Platform: DesktopPlatform = 'win32';
    private readonly screenHost?: ElectronScreenHost;
    private readonly runner: DesktopControlCommandRunner;

    public constructor(options: WindowsDesktopInputBackendConfig = {}) {
        this.screenHost = options.ScreenHost;
        this.runner = options.CommandRunner ?? new NodeProcessCommandRunner();
    }

    public async CheckAccessibilityPermission(): Promise<boolean> {
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_CHECK_DESKTOP_PS,
        ]);
        return res.ExitCode === 0 && res.Stdout.trim().toLowerCase() === 'interactive';
    }

    public async RequestAccessibilityPermission(): Promise<boolean> {
        return this.CheckAccessibilityPermission();
    }

    public async GetActiveWindowInfo(): Promise<DesktopActiveWindowInfo> {
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_ACTIVE_WINDOW_PS,
        ]);
        if (res.ExitCode !== 0) {
            return {
                AppName: 'Windows Secure Desktop',
                ProcessName: 'consent.exe',
                WindowTitle: 'User Account Control',
                IsSecureDesktop: true,
            };
        }
        return parseActiveWindowJson(res.Stdout);
    }

    public async GetAccessibilityTree(maxDepth: number = DEFAULT_AX_MAX_DEPTH): Promise<DesktopAccessibilityNode | null> {
        await this.assertInteractiveDesktop();
        const boundedDepth = Math.min(8, Math.max(1, Math.floor(maxDepth)));
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_UIA_TREE_PS.replace('__MAX_DEPTH__', String(boundedDepth)),
        ]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return null;
        }
        return parseAccessibilityNodeJson(res.Stdout);
    }

    public async CaptureScreenSnapshot(): Promise<string> {
        await this.assertInteractiveDesktop();
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_CAPTURE_SCREEN_PS,
        ]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            throw new DesktopControlPermissionError('Windows screen capture failed.', 'screen_capture_failed');
        }
        return res.Stdout.trim();
    }

    public async GetCursorPosition(): Promise<DesktopCursorPoint | null> {
        const fromScreen = this.screenHost?.GetCursorScreenPoint?.();
        if (fromScreen) {
            return fromScreen;
        }
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_CURSOR_POS_PS,
        ]);
        if (res.ExitCode !== 0) {
            return null;
        }
        return parseCursorPointJson(res.Stdout);
    }

    public async MoveMouse(x: number, y: number): Promise<void> {
        await this.assertInteractiveDesktop();
        await this.runPowerShellInput('move', [Math.round(x), Math.round(y)]);
    }

    public async Click(x: number, y: number, button: DesktopMouseButton = 'left'): Promise<void> {
        await this.assertInteractiveDesktop();
        await this.runPowerShellInput(`click:${button}`, [Math.round(x), Math.round(y)]);
    }

    public async DoubleClick(x: number, y: number, button: DesktopMouseButton = 'left'): Promise<void> {
        await this.assertInteractiveDesktop();
        await this.runPowerShellInput(`doubleClick:${button}`, [Math.round(x), Math.round(y)]);
    }

    public async Drag(
        fromX: number,
        fromY: number,
        toX: number,
        toY: number,
        button: DesktopMouseButton = 'left'
    ): Promise<void> {
        await this.assertInteractiveDesktop();
        await this.runPowerShellInput(`drag:${button}`, [
            Math.round(fromX),
            Math.round(fromY),
            Math.round(toX),
            Math.round(toY),
        ]);
    }

    public async Scroll(deltaX: number, deltaY: number, x?: number, y?: number): Promise<void> {
        await this.assertInteractiveDesktop();
        await this.runPowerShellInput('scroll', [
            Math.round(deltaX),
            Math.round(deltaY),
            x !== undefined ? Math.round(x) : -1,
            y !== undefined ? Math.round(y) : -1,
        ]);
    }

    public async TypeText(text: string): Promise<void> {
        await this.assertInteractiveDesktop();
        const res = await this.runner.Run(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SEND_UNICODE_TEXT_PS],
            { Input: text }
        );
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `Windows SendInput text entry failed: ${res.Stderr.trim() || 'unknown error'}`,
                'os_input_failed'
            );
        }
    }

    public async KeyPress(key: string, modifiers: readonly string[] = []): Promise<void> {
        await this.assertInteractiveDesktop();
        const payload = JSON.stringify({
            Key: sanitizeKeyIdentifier(key),
            Modifiers: modifiers.map(sanitizeKeyIdentifier).filter(Boolean),
        });
        const res = await this.runner.Run(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SEND_KEY_PS],
            { Input: payload }
        );
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `Windows SendInput key press failed: ${res.Stderr.trim() || 'unknown error'}`,
                'os_input_failed'
            );
        }
    }

    private async assertInteractiveDesktop(): Promise<void> {
        const interactive = await this.CheckAccessibilityPermission();
        if (!interactive) {
            throw new DesktopControlPermissionError(
                'Windows input blocked: UAC or Secure Desktop is active.',
                'secure_desktop_active'
            );
        }
    }

    private async runPowerShellInput(action: string, coords: readonly number[]): Promise<void> {
        const payload = JSON.stringify({ Action: action, Coords: coords });
        const res = await this.runner.Run(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_MOUSE_INPUT_PS],
            { Input: payload }
        );
        if (res.ExitCode !== 0) {
            throw new DesktopControlPermissionError(
                `Windows SendInput mouse action failed: ${res.Stderr.trim() || 'unknown error'}`,
                'os_input_failed'
            );
        }
    }
}

/** Detected Linux desktop display server protocol. */
export type LinuxDisplayServer = 'x11' | 'wayland' | 'unknown';

/** Configuration constructing {@link LinuxDesktopInputBackend}. */
export interface LinuxDesktopInputBackendConfig {
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
    readonly Env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Linux native desktop input & accessibility backend detecting X11 (`xdotool` + `wmctrl`)
 * vs Wayland (`ydotool` + AT-SPI), strictly failing closed when the display server or
 * required input utility is unavailable.
 */
export class LinuxDesktopInputBackend implements INativeDesktopInputBackend {
    public readonly Platform: DesktopPlatform = 'linux';
    private readonly screenHost?: ElectronScreenHost;
    private readonly runner: DesktopControlCommandRunner;
    private readonly env: Readonly<Record<string, string | undefined>>;

    public constructor(options: LinuxDesktopInputBackendConfig = {}) {
        this.screenHost = options.ScreenHost;
        this.runner = options.CommandRunner ?? new NodeProcessCommandRunner();
        this.env = options.Env ?? process.env;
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
            return parseActiveWindowJson(atSpiRes.Stdout);
        }
        throw new DesktopControlPermissionError(
            `Linux active window inspection unavailable on "${server}" session.`,
            'os_backend_unavailable'
        );
    }

    public async GetAccessibilityTree(maxDepth: number = DEFAULT_AX_MAX_DEPTH): Promise<DesktopAccessibilityNode | null> {
        const boundedDepth = Math.min(8, Math.max(1, Math.floor(maxDepth)));
        const res = await this.runner.Run('python3', ['-c', LINUX_ATSPI_TREE_PY, String(boundedDepth)]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return null;
        }
        return parseAccessibilityNodeJson(res.Stdout);
    }

    public async CaptureScreenSnapshot(): Promise<string> {
        await this.assertLinuxToolAvailable();
        const server = this.DetectDisplayServer();
        const tool = server === 'wayland' ? 'grim' : 'import';
        const args = server === 'wayland' ? ['-'] : ['-window', 'root', 'png:-'];
        const res = await this.runner.Run(tool, args);
        if (res.ExitCode !== 0 || !res.Stdout) {
            throw new DesktopControlPermissionError(
                `Linux screenshot tool "${tool}" failed or is not installed.`,
                'screen_capture_failed'
            );
        }
        return Buffer.from(res.Stdout, 'binary').toString('base64');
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
        const args = tool === 'ydotool' ? ['click', '--repeat', '2', btnCode] : ['click', '--repeat', '2', btnCode];
        await this.execChecked(tool, args);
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
            await this.execChecked('ydotool', ['click', '0x40']);
            try {
                await this.MoveMouse(toX, toY);
            } finally {
                await this.execChecked('ydotool', ['click', '0x80']);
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
            const btn = deltaY >= 0 ? '5' : '4';
            await this.execChecked('xdotool', ['click', '--repeat', String(clicks), btn]);
        } else {
            const wheel = deltaY >= 0 ? `-${clicks}` : String(clicks);
            await this.execChecked('ydotool', ['mousemove', '--wheel', '-y', wheel]);
        }
    }

    public async TypeText(text: string): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        if (tool === 'xdotool') {
            await this.execChecked('xdotool', ['type', '--clearmodifiers', '--', text]);
        } else {
            await this.execChecked('ydotool', ['type', '--file', '-'], { Input: text });
        }
    }

    public async KeyPress(key: string, modifiers: readonly string[] = []): Promise<void> {
        const tool = await this.assertLinuxToolAvailable();
        const combo = [...modifiers.map(sanitizeKeyIdentifier), sanitizeKeyIdentifier(key)].filter(Boolean).join('+');
        if (!combo) {
            return;
        }
        if (tool === 'xdotool') {
            await this.execChecked('xdotool', ['key', '--clearmodifiers', combo]);
        } else {
            await this.execChecked('ydotool', ['key', combo]);
        }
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

/** Factory selecting the appropriate native OS input backend for `platform`. */
export function CreatePlatformDesktopInputBackend(options: {
    readonly Platform: DesktopPlatform;
    readonly SystemPreferencesHost?: ElectronSystemPreferencesHost;
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
}): INativeDesktopInputBackend {
    switch (options.Platform) {
        case 'darwin':
            return new MacOSDesktopInputBackend({
                SystemPreferencesHost: options.SystemPreferencesHost,
                ScreenHost: options.ScreenHost,
                CommandRunner: options.CommandRunner,
            });
        case 'win32':
            return new WindowsDesktopInputBackend({
                ScreenHost: options.ScreenHost,
                CommandRunner: options.CommandRunner,
            });
        default:
            return new LinuxDesktopInputBackend({
                ScreenHost: options.ScreenHost,
                CommandRunner: options.CommandRunner,
            });
    }
}

function mapLinuxMouseButton(tool: 'xdotool' | 'ydotool', button: DesktopMouseButton): string {
    if (tool === 'xdotool') {
        return button === 'right' ? '3' : button === 'middle' ? '2' : '1';
    }
    return button === 'right' ? '0xC1' : button === 'middle' ? '0xC2' : '0xC0';
}

function sanitizeKeyIdentifier(raw: string): string {
    return (raw ?? '').trim().replace(/[^A-Za-z0-9_+.-]/g, '');
}

function parseActiveWindowJson(stdout: string): DesktopActiveWindowInfo {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    return {
        AppName: typeof parsed['AppName'] === 'string' ? parsed['AppName'] : '',
        ...(typeof parsed['BundleId'] === 'string' && parsed['BundleId'] ? { BundleId: parsed['BundleId'] } : {}),
        ...(typeof parsed['ProcessName'] === 'string' && parsed['ProcessName']
            ? { ProcessName: parsed['ProcessName'] }
            : {}),
        ...(typeof parsed['ProcessId'] === 'number' ? { ProcessId: parsed['ProcessId'] } : {}),
        WindowTitle: typeof parsed['WindowTitle'] === 'string' ? parsed['WindowTitle'] : '',
        IsSecureDesktop: parsed['IsSecureDesktop'] === true,
        ...(typeof parsed['FocusedElementRole'] === 'string' && parsed['FocusedElementRole']
            ? { FocusedElementRole: parsed['FocusedElementRole'] }
            : {}),
        ...(typeof parsed['FocusedElementSubrole'] === 'string' && parsed['FocusedElementSubrole']
            ? { FocusedElementSubrole: parsed['FocusedElementSubrole'] }
            : {}),
        ...(typeof parsed['FocusedElementLabel'] === 'string' && parsed['FocusedElementLabel']
            ? { FocusedElementLabel: parsed['FocusedElementLabel'] }
            : {}),
        ...(typeof parsed['IsFocusedElementPassword'] === 'boolean'
            ? { IsFocusedElementPassword: parsed['IsFocusedElementPassword'] }
            : {}),
    };
}

function parseAccessibilityNodeJson(stdout: string): DesktopAccessibilityNode | null {
    try {
        const parsed = JSON.parse(stdout.trim()) as DesktopAccessibilityNode;
        return parsed && typeof parsed === 'object' && typeof parsed.Role === 'string' ? parsed : null;
    } catch {
        return null;
    }
}

function parseCursorPointJson(stdout: string): DesktopCursorPoint | null {
    try {
        const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
        const x = parsed['X'];
        const y = parsed['Y'];
        if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
            return { X: x, Y: y };
        }
        return null;
    } catch {
        return null;
    }
}

// ─── Embedded Platform Helper Scripts (Zero Shell Interpolation) ─────────────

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
try {
  const se = Application('System Events');
  const proc = se.applicationProcesses.whose({ unixId: pid })[0];
  if (proc && proc.windows.length > 0) {
    windowTitle = String(proc.windows[0].name() || '');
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
  IsFocusedElementPassword: isPwd
});
`.trim();

const MACOS_AX_TREE_JXA = `
function run(argv) {
  const maxDepth = Math.min(8, Math.max(1, parseInt(argv[0] || '4', 10) || 4));
  const se = Application('System Events');
  const front = se.applicationProcesses.whose({ frontmost: true })[0];
  if (!front || front.windows.length === 0) return 'null';
  function walk(el, depth) {
    let role = 'AXUnknown';
    let subrole = '';
    let name = '';
    try { role = String(el.role() || 'AXUnknown'); } catch (e) {}
    try { subrole = String(el.subrole() || ''); } catch (e) {}
    try { name = String(el.title() || el.description() || ''); } catch (e) {}
    const isPwd = subrole === 'AXSecureTextField' || role === 'AXSecureTextField';
    const node = { Role: role, Subrole: subrole || undefined, Name: name || undefined, IsPasswordField: isPwd };
    if (depth < maxDepth) {
      try {
        const ui = el.uiElements();
        const children = [];
        for (let i = 0; i < Math.min(ui.length, 32); i++) {
          children.push(walk(ui[i], depth + 1));
        }
        if (children.length > 0) node.Children = children;
      } catch (e) {}
    }
    return node;
  }
  return JSON.stringify(walk(front.windows[0], 0));
}
`.trim();

const MACOS_CURSOR_POS_JXA = `
ObjC.import('AppKit');
const pt = $.NSEvent.mouseLocation;
const screen = $.NSScreen.mainScreen;
const h = screen ? screen.frame.size.height : 0;
JSON.stringify({ X: Math.round(pt.x), Y: Math.round(h - pt.y) });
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

const WINDOWS_CHECK_DESKTOP_PS = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MjDesktopCheck {
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool CloseDesktop(IntPtr hDesktop);
  public static bool IsInteractive() {
    IntPtr h = OpenInputDesktop(0, false, 0x0100);
    if (h == IntPtr.Zero) return false;
    CloseDesktop(h);
    return true;
  }
}
"@;
if ([MjDesktopCheck]::IsInteractive()) { Write-Output 'interactive' } else { Write-Output 'secure' }
`.trim();

const WINDOWS_ACTIVE_WINDOW_PS = `
Add-Type -AssemblyName UIAutomationClient;
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MjWinInfo {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesktop);
}
"@;
$desk = [MjWinInfo]::OpenInputDesktop(0, $false, 0x0100);
if ($desk -eq [IntPtr]::Zero) {
  @{ AppName='Windows Secure Desktop'; ProcessName='consent.exe'; WindowTitle='User Account Control'; IsSecureDesktop=$true } | ConvertTo-Json -Compress; exit 0
}
[MjWinInfo]::CloseDesktop($desk) | Out-Null;
$h = [MjWinInfo]::GetForegroundWindow();
$sb = New-Object System.Text.StringBuilder 512;
[MjWinInfo]::GetWindowText($h, $sb, 512) | Out-Null;
[uint32]$pidOut = 0;
[MjWinInfo]::GetWindowThreadProcessId($h, [ref]$pidOut) | Out-Null;
$proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue;
$isPwd = $false; $role = ''; $label = '';
try {
  $focused = [System.Windows.Automation.AutomationElement]::FocusedElement;
  if ($focused -ne $null) {
    $isPwd = [bool]$focused.Current.IsPassword;
    $role = $focused.Current.ControlType.ProgrammaticName;
    $label = $focused.Current.Name;
  }
} catch {}
$procName = if ($proc) { "$($proc.ProcessName).exe" } else { '' };
@{ AppName=($proc.ProcessName); ProcessName=$procName; ProcessId=[int]$pidOut; WindowTitle=$sb.ToString(); IsSecureDesktop=$false; FocusedElementRole=$role; FocusedElementLabel=$label; IsFocusedElementPassword=$isPwd } | ConvertTo-Json -Compress
`.trim();

const WINDOWS_UIA_TREE_PS = `
Add-Type -AssemblyName UIAutomationClient;
$el = [System.Windows.Automation.AutomationElement]::FocusedElement;
if ($el -eq $null) { Write-Output 'null'; exit 0 }
@{ Role=$el.Current.ControlType.ProgrammaticName; Name=$el.Current.Name; IsPasswordField=[bool]$el.Current.IsPassword; MaxDepth=__MAX_DEPTH__ } | ConvertTo-Json -Compress
`.trim();

const WINDOWS_CAPTURE_SCREEN_PS = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing;
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height;
$g = [System.Drawing.Graphics]::FromImage($bmp);
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size);
$ms = New-Object System.IO.MemoryStream;
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png);
[Convert]::ToBase64String($ms.ToArray())
`.trim();

const WINDOWS_CURSOR_POS_PS = `
Add-Type -AssemblyName System.Windows.Forms;
$p = [System.Windows.Forms.Cursor]::Position;
@{ X=$p.X; Y=$p.Y } | ConvertTo-Json -Compress
`.trim();

const WINDOWS_MOUSE_INPUT_PS = `
$raw = [Console]::In.ReadToEnd() | ConvertFrom-Json;
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MjSendMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
}
"@;
$act = [string]$raw.Action;
$c = $raw.Coords;
if ($act -eq 'move') { [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null }
elseif ($act -like 'click:*') {
  [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null;
  $down = if ($act -eq 'click:right') { 0x08 } elseif ($act -eq 'click:middle') { 0x20 } else { 0x02 };
  $up = if ($act -eq 'click:right') { 0x10 } elseif ($act -eq 'click:middle') { 0x40 } else { 0x04 };
  [MjSendMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero);
  [MjSendMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero);
}
elseif ($act -like 'doubleClick:*') {
  [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null;
  for ($i=0; $i -lt 2; $i++) {
    [MjSendMouse]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero);
    [MjSendMouse]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero);
  }
}
elseif ($act -like 'drag:*') {
  [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null;
  [MjSendMouse]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero);
  [MjSendMouse]::SetCursorPos([int]$c[2], [int]$c[3]) | Out-Null;
  [MjSendMouse]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero);
}
elseif ($act -eq 'scroll') {
  if ([int]$c[2] -ge 0 -and [int]$c[3] -ge 0) { [MjSendMouse]::SetCursorPos([int]$c[2], [int]$c[3]) | Out-Null }
  [MjSendMouse]::mouse_event(0x0800, 0, 0, -[int]$c[1], [UIntPtr]::Zero);
}
`.trim();

const WINDOWS_SEND_UNICODE_TEXT_PS = `
$text = [Console]::In.ReadToEnd();
Add-Type -AssemblyName System.Windows.Forms;
$escaped = $text -replace '([+^%~(){}\\[\\]])','{$1}';
[System.Windows.Forms.SendKeys]::SendWait($escaped)
`.trim();

const WINDOWS_SEND_KEY_PS = `
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json;
Add-Type -AssemblyName System.Windows.Forms;
$prefix = '';
foreach ($m in $payload.Modifiers) {
  $l = ([string]$m).ToLower();
  if ($l -eq 'shift') { $prefix += '+' }
  elseif ($l -eq 'alt') { $prefix += '%' }
  elseif ($l -eq 'ctrl' -or $l -eq 'control' -or $l -eq 'controlormeta') { $prefix += '^' }
}
[System.Windows.Forms.SendKeys]::SendWait("$prefix$($payload.Key)")
`.trim();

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

const LINUX_ATSPI_TREE_PY = `
import json, sys
max_depth = int(sys.argv[1]) if len(sys.argv) > 1 else 4
try:
    import pyatspi
    def walk(node, depth):
        role = node.getRoleName()
        item = {"Role": role, "Name": node.name or "", "IsPasswordField": role == "password text"}
        if depth < max_depth:
            children = [walk(node[i], depth + 1) for i in range(min(node.childCount, 32))]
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
