/**
 * @fileoverview macOS native desktop input & accessibility backend using Electron's
 * `systemPreferences.isTrustedAccessibilityClient`, a compiled-on-demand native Swift
 * `ApplicationServices` (`AXUIElement`) helper for fast deep accessibility tree capture
 * (~15-30ms, with JXA fallback when `swiftc` is unavailable), plus JXA (`osascript -l JavaScript`)
 * bridging `AppKit` / `CoreGraphics` (`CGEvent`, `CGWindowListCopyWindowInfo`).
 *
 * Strictly fails closed (`DesktopControlPermissionError`) when Accessibility TCC permission
 * is not granted.
 */

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
    DesktopPlatform,
    DisplayBounds,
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
    ParseCursorPointJson,
    ParseVisibleWindowsJson,
    SanitizeKeyIdentifier,
    WINDOW_ON_DISPLAY_MIN_OVERLAP_RATIO,
    WINDOW_RELOCATION_MIN_SIDE_INSET_PX,
    WINDOW_RELOCATION_MIN_TOP_INSET_PX,
} from './command-runner.js';

/** Configuration constructing {@link MacOSDesktopInputBackend}. */
export interface MacOSDesktopInputBackendConfig {
    readonly SystemPreferencesHost?: ElectronSystemPreferencesHost;
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
    readonly ReadFileBytes?: (filePath: string) => Promise<Uint8Array>;
    readonly UnlinkFile?: (filePath: string) => Promise<void>;
    readonly FileExists?: (filePath: string) => Promise<boolean>;
    readonly EnsureDir?: (dirPath: string) => Promise<void>;
    readonly WriteTextFile?: (filePath: string, content: string) => Promise<void>;
    readonly AxHelperCacheDir?: string;
}

const DEFAULT_AX_MAX_NODES = 300; // Caps BFS traversal for responsive ~15-30ms snapshots while capturing dense SwiftUI panes
const DEFAULT_AX_DEADLINE_MS = 250; // Hard wall-clock deadline for native AXUIElement traversal
const AX_SWIFTC_COMPILE_TIMEOUT_MS = 30_000; // Generous one-time compilation budget for swiftc -O

/** Deterministic path for the cached native Swift AXUIElement helper binary. */
export function ComputeMacOSAxHelperBinaryPath(cacheDir: string = join(tmpdir(), 'mj-desktop-ax-helper')): {
    readonly Dir: string;
    readonly SourcePath: string;
    readonly BinaryPath: string;
    readonly Hash: string;
} {
    return computeSwiftHelperPaths('ax-tree', MACOS_AX_TREE_SWIFT, cacheDir);
}

/** Deterministic path for the cached native Swift AXUIElement action helper binary (`move-window` / `set-value`). */
export function ComputeMacOSAxActionHelperBinaryPath(cacheDir: string = join(tmpdir(), 'mj-desktop-ax-helper')): {
    readonly Dir: string;
    readonly SourcePath: string;
    readonly BinaryPath: string;
    readonly Hash: string;
} {
    return computeSwiftHelperPaths('ax-action', MACOS_AX_ACTION_SWIFT, cacheDir);
}

function computeSwiftHelperPaths(
    prefix: string,
    source: string,
    cacheDir: string
): {
    readonly Dir: string;
    readonly SourcePath: string;
    readonly BinaryPath: string;
    readonly Hash: string;
} {
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 12);
    return {
        Dir: cacheDir,
        SourcePath: join(cacheDir, `${prefix}-${hash}.swift`),
        BinaryPath: join(cacheDir, `${prefix}-${hash}`),
        Hash: hash,
    };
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
    private readonly fileExists: (filePath: string) => Promise<boolean>;
    private readonly ensureDir: (dirPath: string) => Promise<void>;
    private readonly writeTextFile: (filePath: string, content: string) => Promise<void>;
    private readonly axHelperPaths: ReturnType<typeof ComputeMacOSAxHelperBinaryPath>;
    private readonly axActionHelperPaths: ReturnType<typeof ComputeMacOSAxActionHelperBinaryPath>;
    private axCompilePromise: Promise<string | null> | null = null;
    private axActionCompilePromise: Promise<string | null> | null = null;
    private axSwiftUnavailable = false;
    private axActionSwiftUnavailable = false;

    public constructor(options: MacOSDesktopInputBackendConfig = {}) {
        this.sysPrefs = options.SystemPreferencesHost;
        this.screenHost = options.ScreenHost;
        this.runner = options.CommandRunner ?? new NodeProcessCommandRunner();
        this.readFileBytes = options.ReadFileBytes ?? (async (p) => new Uint8Array(await readFile(p)));
        this.useCustomUnlink = options.UnlinkFile !== undefined;
        this.unlinkFile = options.UnlinkFile ?? (async (p) => unlink(p));
        this.fileExists =
            options.FileExists ??
            (async (p) => {
                try {
                    const info = await stat(p);
                    return info.isFile() && info.size > 0;
                } catch {
                    return false;
                }
            });
        this.ensureDir =
            options.EnsureDir ??
            (async (d) => {
                await mkdir(d, { recursive: true, mode: 0o700 });
            });
        this.writeTextFile =
            options.WriteTextFile ??
            (async (p, content) => {
                await writeFile(p, content, { encoding: 'utf8', mode: 0o600 });
            });
        this.axHelperPaths = ComputeMacOSAxHelperBinaryPath(options.AxHelperCacheDir);
        this.axActionHelperPaths = ComputeMacOSAxActionHelperBinaryPath(options.AxHelperCacheDir);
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
        const nativeBinary = await this.ensureSwiftAxHelperBinary();
        if (nativeBinary) {
            const nativeRes = await this.runner.Run(nativeBinary, [
                String(boundedDepth),
                String(DEFAULT_AX_MAX_NODES),
                String(DEFAULT_AX_DEADLINE_MS),
            ]);
            if (nativeRes.ExitCode === 0 && nativeRes.Stdout.trim()) {
                return ParseAccessibilityNodeJson(nativeRes.Stdout);
            }
        }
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

    public async MoveActiveWindowToDisplay(bounds: DisplayBounds, excludeProcessId?: number): Promise<boolean> {
        await this.assertAccessibilityGranted();
        if (
            !Number.isFinite(bounds.X) ||
            !Number.isFinite(bounds.Y) ||
            !Number.isFinite(bounds.Width) ||
            !Number.isFinite(bounds.Height) ||
            bounds.Width <= 0 ||
            bounds.Height <= 0
        ) {
            return false;
        }
        const nativeBinary = await this.ensureSwiftAxActionHelperBinary();
        if (!nativeBinary) {
            return false;
        }
        const args = [
            'move-window',
            String(Math.round(bounds.X)),
            String(Math.round(bounds.Y)),
            String(Math.round(bounds.Width)),
            String(Math.round(bounds.Height)),
            String(excludeProcessId && Number.isFinite(excludeProcessId) ? Math.round(excludeProcessId) : 0),
        ];
        const res = await this.runner.Run(nativeBinary, args);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return false;
        }
        try {
            const parsed = JSON.parse(res.Stdout.trim()) as { Moved?: unknown };
            return parsed.Moved === true;
        } catch {
            return false;
        }
    }

    public async SetElementValue(request: DesktopElementValueRequest): Promise<DesktopElementValueResult> {
        await this.assertAccessibilityGranted();
        if (!request.Role?.trim() || !Number.isFinite(request.Value)) {
            return { Updated: false };
        }
        const nativeBinary = await this.ensureSwiftAxActionHelperBinary();
        if (!nativeBinary) {
            return { Updated: false };
        }
        const payload = JSON.stringify({
            Role: request.Role.trim(),
            ...(request.Name ? { Name: request.Name } : {}),
            ...(request.Bounds ? { Bounds: request.Bounds } : {}),
            Value: request.Value,
            Normalized: request.Normalized === true,
        });
        const res = await this.runner.Run(nativeBinary, ['set-value'], { Input: payload });
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return { Updated: false };
        }
        try {
            const parsed = JSON.parse(res.Stdout.trim()) as {
                Updated?: unknown;
                AppliedValue?: unknown;
                MinValue?: unknown;
                MaxValue?: unknown;
            };
            return {
                Updated: parsed.Updated === true,
                ...(typeof parsed.AppliedValue === 'number' && Number.isFinite(parsed.AppliedValue)
                    ? { AppliedValue: parsed.AppliedValue }
                    : {}),
                ...(typeof parsed.MinValue === 'number' && Number.isFinite(parsed.MinValue)
                    ? { MinValue: parsed.MinValue }
                    : {}),
                ...(typeof parsed.MaxValue === 'number' && Number.isFinite(parsed.MaxValue)
                    ? { MaxValue: parsed.MaxValue }
                    : {}),
            };
        } catch {
            return { Updated: false };
        }
    }

    private async ensureSwiftAxHelperBinary(): Promise<string | null> {
        if (this.axSwiftUnavailable) {
            return null;
        }
        if (await this.fileExists(this.axHelperPaths.BinaryPath)) {
            return this.axHelperPaths.BinaryPath;
        }
        if (!this.axCompilePromise) {
            this.axCompilePromise = this.compileSwiftHelper(this.axHelperPaths, MACOS_AX_TREE_SWIFT)
                .then((bin) => {
                    if (!bin) {
                        this.axSwiftUnavailable = true;
                    }
                    return bin;
                })
                .finally(() => {
                    this.axCompilePromise = null;
                });
        }
        return this.axCompilePromise;
    }

    private async ensureSwiftAxActionHelperBinary(): Promise<string | null> {
        if (this.axActionSwiftUnavailable) {
            return null;
        }
        if (await this.fileExists(this.axActionHelperPaths.BinaryPath)) {
            return this.axActionHelperPaths.BinaryPath;
        }
        if (!this.axActionCompilePromise) {
            this.axActionCompilePromise = this.compileSwiftHelper(this.axActionHelperPaths, MACOS_AX_ACTION_SWIFT)
                .then((bin) => {
                    if (!bin) {
                        this.axActionSwiftUnavailable = true;
                    }
                    return bin;
                })
                .finally(() => {
                    this.axActionCompilePromise = null;
                });
        }
        return this.axActionCompilePromise;
    }

    private async compileSwiftHelper(
        paths: ReturnType<typeof computeSwiftHelperPaths>,
        source: string
    ): Promise<string | null> {
        try {
            await this.ensureDir(paths.Dir);
            await this.writeTextFile(paths.SourcePath, source);
            const compileRes = await this.runner.Run(
                'swiftc',
                ['-O', paths.SourcePath, '-o', paths.BinaryPath],
                { TimeoutMs: AX_SWIFTC_COMPILE_TIMEOUT_MS }
            );
            if (compileRes.ExitCode !== 0) {
                return null;
            }
            return paths.BinaryPath;
        } catch {
            return null;
        }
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

// ─── Embedded macOS Native Swift AXUIElement Helper (~15-30ms BFS) ───────────

/**
 * Self-contained Swift helper using `ApplicationServices` (`AXUIElement`) directly instead of
 * slow `System Events` AppleEvent IPC. Targets the frontmost app's focused window and emits
 * JSON matching `DesktopAccessibilityNode` (sanitized by `SensitiveTargetGuard` in host).
 */
export const MACOS_AX_TREE_SWIFT = `
import AppKit
import ApplicationServices
import Foundation

func clampInt(_ value: Int, minVal: Int, maxVal: Int) -> Int {
    return max(minVal, min(maxVal, value))
}

func truncate(_ value: String, maxLen: Int) -> String {
    if value.count <= maxLen { return value }
    let idx = value.index(value.startIndex, offsetBy: maxLen)
    return String(value[..<idx])
}

func copyAttr(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var out: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &out)
    return err == .success ? out : nil
}

func copyString(_ el: AXUIElement, _ attr: String) -> String {
    guard let val = copyAttr(el, attr) else { return "" }
    if let s = val as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let n = val as? NSNumber { return n.stringValue }
    return ""
}

func copyBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    guard let val = copyAttr(el, attr) else { return nil }
    if let b = val as? Bool { return b }
    if let n = val as? NSNumber { return n.boolValue }
    return nil
}

func copyDouble(_ el: AXUIElement, _ attr: String) -> Double? {
    guard let val = copyAttr(el, attr) else { return nil }
    if let n = val as? NSNumber {
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }
    if let s = val as? String, let d = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)), d.isFinite {
        return d
    }
    return nil
}

func copyBounds(_ el: AXUIElement) -> [String: Int]? {
    guard let posRef = copyAttr(el, kAXPositionAttribute),
          let sizeRef = copyAttr(el, kAXSizeAttribute) else {
        return nil
    }
    var pt = CGPoint.zero
    var sz = CGSize.zero
    guard CFGetTypeID(posRef) == AXValueGetTypeID(),
          CFGetTypeID(sizeRef) == AXValueGetTypeID(),
          AXValueGetValue(posRef as! AXValue, .cgPoint, &pt),
          AXValueGetValue(sizeRef as! AXValue, .cgSize, &sz),
          sz.width > 0, sz.height > 0,
          pt.x.isFinite, pt.y.isFinite, sz.width.isFinite, sz.height.isFinite else {
        return nil
    }
    return [
        "X": Int(pt.x.rounded()),
        "Y": Int(pt.y.rounded()),
        "Width": Int(sz.width.rounded()),
        "Height": Int(sz.height.rounded()),
    ]
}

let valueRoles: Set<String> = [
    "AXRadioButton", "AXCheckBox", "AXPopUpButton", "AXSlider",
    "AXSwitch", "AXTab", "AXComboBox", "AXMenuButton",
    "AXDisclosureTriangle", "AXIncrementor", "AXColorWell",
]

func readNode(_ el: AXUIElement) -> [String: Any] {
    let role = copyString(el, kAXRoleAttribute)
    let safeRole = role.isEmpty ? "AXUnknown" : role
    let subrole = copyString(el, kAXSubroleAttribute)
    let isPwd = safeRole == "AXSecureTextField" || subrole == "AXSecureTextField"
    let title = copyString(el, kAXTitleAttribute)
    let desc = isPwd ? "" : copyString(el, kAXDescriptionAttribute)
    let help = isPwd ? "" : copyString(el, kAXHelpAttribute)
    let primaryName = !title.isEmpty ? title : (!desc.isEmpty ? desc : help)
    let secondaryDesc = (!desc.isEmpty && desc != primaryName) ? desc : ((!help.isEmpty && help != primaryName) ? help : "")

    var node: [String: Any] = [
        "Role": safeRole,
        "IsPasswordField": isPwd,
    ]
    if !subrole.isEmpty { node["Subrole"] = subrole }
    if !primaryName.isEmpty { node["Name"] = truncate(primaryName, maxLen: 80) }
    if !secondaryDesc.isEmpty && !isPwd { node["Description"] = truncate(secondaryDesc, maxLen: 80) }

    var rawValue: CFTypeRef? = nil
    if !isPwd && valueRoles.contains(safeRole) {
        rawValue = copyAttr(el, kAXValueAttribute)
        if let v = rawValue {
            let valStr: String
            if let s = v as? String { valStr = s.trimmingCharacters(in: .whitespacesAndNewlines) }
            else if let n = v as? NSNumber { valStr = n.stringValue }
            else { valStr = "" }
            if !valStr.isEmpty {
                node["Value"] = truncate(valStr, maxLen: 60)
            }
        }
        if safeRole == "AXSlider" {
            if let minVal = copyDouble(el, kAXMinValueAttribute) { node["MinValue"] = minVal }
            if let maxVal = copyDouble(el, kAXMaxValueAttribute) { node["MaxValue"] = maxVal }
        }
    }

    if let enabled = copyBool(el, kAXEnabledAttribute) { node["Enabled"] = enabled }
    if let focused = copyBool(el, kAXFocusedAttribute) { node["Focused"] = focused }
    if let selected = copyBool(el, kAXSelectedAttribute) {
        node["Selected"] = selected
    } else if !isPwd && (safeRole == "AXRadioButton" || safeRole == "AXCheckBox" || safeRole == "AXSwitch") {
        if let n = rawValue as? NSNumber, n.boolValue {
            node["Selected"] = true
        }
    }
    if let bounds = copyBounds(el) { node["Bounds"] = bounds }
    return node
}

final class NodeRef {
    let element: AXUIElement
    let depth: Int
    var data: [String: Any]
    var children: [NodeRef] = []
    init(element: AXUIElement, depth: Int, data: [String: Any]) {
        self.element = element
        self.depth = depth
        self.data = data
    }
    func toJSON() -> [String: Any] {
        var out = data
        if !children.isEmpty {
            out["Children"] = children.map { $0.toJSON() }
        }
        return out
    }
}

let args = CommandLine.arguments
let maxDepth = clampInt(args.count > 1 ? (Int(args[1]) ?? 12) : 12, minVal: 1, maxVal: 12)
let maxNodes = clampInt(args.count > 2 ? (Int(args[2]) ?? 300) : 300, minVal: 1, maxVal: 1000)
let deadlineMs = Double(clampInt(args.count > 3 ? (Int(args[3]) ?? 250) : 250, minVal: 50, maxVal: 5000))
let deadline = CFAbsoluteTimeGetCurrent() + (deadlineMs / 1000.0)
let maxChildrenPerNode = 64

guard let frontApp = NSWorkspace.shared.frontmostApplication else {
    print("null")
    exit(0)
}
let appEl = AXUIElementCreateApplication(frontApp.processIdentifier)
var rootWin: AXUIElement? = nil
if let focused = copyAttr(appEl, kAXFocusedWindowAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() {
    rootWin = (focused as! AXUIElement)
} else if let wins = copyAttr(appEl, kAXWindowsAttribute) as? [AXUIElement], let first = wins.first {
    rootWin = first
}
guard let rootEl = rootWin else {
    print("null")
    exit(0)
}

let rootRef = NodeRef(element: rootEl, depth: 0, data: readNode(rootEl))
var queue: [NodeRef] = [rootRef]
var visited = 1
var qIdx = 0

while qIdx < queue.count && visited < maxNodes && CFAbsoluteTimeGetCurrent() < deadline {
    let cur = queue[qIdx]
    qIdx += 1
    if cur.depth >= maxDepth { continue }
    guard let children = copyAttr(cur.element, kAXChildrenAttribute) as? [AXUIElement], !children.isEmpty else {
        continue
    }
    let limit = min(children.count, maxChildrenPerNode)
    for i in 0..<limit {
        if visited >= maxNodes || CFAbsoluteTimeGetCurrent() >= deadline { break }
        let childEl = children[i]
        let childRef = NodeRef(element: childEl, depth: cur.depth + 1, data: readNode(childEl))
        cur.children.append(childRef)
        visited += 1
        queue.append(childRef)
    }
}

if let data = try? JSONSerialization.data(withJSONObject: rootRef.toJSON(), options: []),
   let str = String(data: data, encoding: .utf8) {
    print(str)
} else {
    print("null")
}
`.trim();

// ─── Embedded macOS Native Swift AXUIElement Action Helper ──────────────────

/**
 * Native Swift helper for `AXUIElement` window relocation (`move-window`) and direct non-password
 * slider/value assignment (`set-value`). Keeps all payload strings on stdin (never argv).
 */
export const MACOS_AX_ACTION_SWIFT = `
import AppKit
import ApplicationServices
import Foundation

func copyAttr(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var out: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &out)
    return err == .success ? out : nil
}

func copyString(_ el: AXUIElement, _ attr: String) -> String {
    guard let val = copyAttr(el, attr) else { return "" }
    if let s = val as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let n = val as? NSNumber { return n.stringValue }
    return ""
}

func copyDouble(_ el: AXUIElement, _ attr: String) -> Double? {
    guard let val = copyAttr(el, attr) else { return nil }
    if let n = val as? NSNumber, n.doubleValue.isFinite { return n.doubleValue }
    if let s = val as? String, let d = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)), d.isFinite { return d }
    return nil
}

func copyRect(_ el: AXUIElement) -> CGRect? {
    guard let posRef = copyAttr(el, kAXPositionAttribute),
          let sizeRef = copyAttr(el, kAXSizeAttribute) else {
        return nil
    }
    var pt = CGPoint.zero
    var sz = CGSize.zero
    guard CFGetTypeID(posRef) == AXValueGetTypeID(),
          CFGetTypeID(sizeRef) == AXValueGetTypeID(),
          AXValueGetValue(posRef as! AXValue, .cgPoint, &pt),
          AXValueGetValue(sizeRef as! AXValue, .cgSize, &sz),
          sz.width > 0, sz.height > 0,
          pt.x.isFinite, pt.y.isFinite, sz.width.isFinite, sz.height.isFinite else {
        return nil
    }
    return CGRect(origin: pt, size: sz)
}

func emitJSON(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("{}")
    }
}

func frontmostWindow(excludePid: Int32) -> AXUIElement? {
    guard let frontApp = NSWorkspace.shared.frontmostApplication else { return nil }
    if excludePid > 0 && frontApp.processIdentifier == excludePid { return nil }
    let appEl = AXUIElementCreateApplication(frontApp.processIdentifier)
    if let focused = copyAttr(appEl, kAXFocusedWindowAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() {
        return (focused as! AXUIElement)
    }
    if let wins = copyAttr(appEl, kAXWindowsAttribute) as? [AXUIElement], let first = wins.first {
        return first
    }
    return nil
}

func handleMoveWindow(_ args: [String]) {
    guard args.count >= 6,
          let dx = Double(args[2]), let dy = Double(args[3]),
          let dw = Double(args[4]), let dh = Double(args[5]),
          dw > 0, dh > 0 else {
        emitJSON(["Moved": false])
        return
    }
    let excludePid = args.count > 6 ? (Int32(args[6]) ?? 0) : 0
    guard let winEl = frontmostWindow(excludePid: excludePid), let rect = copyRect(winEl) else {
        emitJSON(["Moved": false])
        return
    }
    let disp = CGRect(x: dx, y: dy, width: dw, height: dh)
    let center = CGPoint(x: rect.midX, y: rect.midY)
    let centerInside = disp.contains(center)
    let inter = rect.intersection(disp)
    let winArea = rect.width * rect.height
    let overlapRatio = inter.isNull ? 0.0 : (inter.width * inter.height) / winArea
    if centerInside && overlapRatio >= ${WINDOW_ON_DISPLAY_MIN_OVERLAP_RATIO} {
        emitJSON(["Moved": false])
        return
    }
    let rawX = dx + max(${WINDOW_RELOCATION_MIN_SIDE_INSET_PX}.0, ((dw - rect.width) / 2.0).rounded())
    let rawY = dy + max(${WINDOW_RELOCATION_MIN_TOP_INSET_PX}.0, ((dh - rect.height) / 2.0).rounded())
    let maxX = max(dx, dx + dw - rect.width)
    let maxY = max(dy, dy + dh - rect.height)
    var targetPt = CGPoint(x: max(dx, min(maxX, rawX)), y: max(dy, min(maxY, rawY)))
    guard let axPt = AXValueCreate(.cgPoint, &targetPt) else {
        emitJSON(["Moved": false])
        return
    }
    let err = AXUIElementSetAttributeValue(winEl, kAXPositionAttribute as CFString, axPt)
    emitJSON(["Moved": err == .success])
}

func elementLabel(_ el: AXUIElement) -> String {
    let t = copyString(el, kAXTitleAttribute)
    if !t.isEmpty { return t }
    let d = copyString(el, kAXDescriptionAttribute)
    if !d.isEmpty { return d }
    return copyString(el, kAXHelpAttribute)
}

func handleSetValue() {
    let stdinData = FileHandle.standardInput.readDataToEndOfFile()
    guard let json = (try? JSONSerialization.jsonObject(with: stdinData, options: [])) as? [String: Any],
          let wantedRoleRaw = json["Role"] as? String,
          !wantedRoleRaw.isEmpty,
          let rawTargetVal = (json["Value"] as? NSNumber)?.doubleValue,
          rawTargetVal.isFinite else {
        emitJSON(["Updated": false])
        return
    }
    let wantedRole = wantedRoleRaw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let wantedName = (json["Name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    let normalized = (json["Normalized"] as? Bool) ?? false
    var targetCenter: CGPoint? = nil
    if let b = json["Bounds"] as? [String: Any],
       let bx = (b["X"] as? NSNumber)?.doubleValue,
       let by = (b["Y"] as? NSNumber)?.doubleValue,
       let bw = (b["Width"] as? NSNumber)?.doubleValue,
       let bh = (b["Height"] as? NSNumber)?.doubleValue,
       bw > 0, bh > 0 {
        targetCenter = CGPoint(x: bx + bw / 2.0, y: by + bh / 2.0)
    }

    guard let rootEl = frontmostWindow(excludePid: 0) else {
        emitJSON(["Updated": false])
        return
    }

    var queue: [(AXUIElement, Int)] = [(rootEl, 0)]
    var qIdx = 0
    var visited = 1
    let maxNodes = 400
    let maxDepth = 12
    let deadline = CFAbsoluteTimeGetCurrent() + 0.35
    var bestEl: AXUIElement? = nil
    var bestScore = -1.0

    while qIdx < queue.count && visited < maxNodes && CFAbsoluteTimeGetCurrent() < deadline {
        let (cur, depth) = queue[qIdx]
        qIdx += 1
        let role = copyString(cur, kAXRoleAttribute).lowercased()
        let subrole = copyString(cur, kAXSubroleAttribute).lowercased()
        let isPwd = role == "axsecuretextfield" || subrole == "axsecuretextfield"
        if !isPwd && role == wantedRole {
            var score = 10.0
            let lbl = elementLabel(cur).lowercased()
            if !wantedName.isEmpty {
                if lbl == wantedName { score += 100.0 }
                else if lbl.contains(wantedName) || wantedName.contains(lbl) && !lbl.isEmpty { score += 40.0 }
                else { score -= 20.0 }
            }
            if let tc = targetCenter, let rect = copyRect(cur) {
                let dist = hypot(rect.midX - tc.x, rect.midY - tc.y)
                score += max(0.0, 50.0 - dist * 0.25)
            }
            if score > bestScore {
                bestScore = score
                bestEl = cur
            }
        }
        if depth >= maxDepth { continue }
        guard let children = copyAttr(cur, kAXChildrenAttribute) as? [AXUIElement] else { continue }
        for child in children.prefix(64) {
            if visited >= maxNodes || CFAbsoluteTimeGetCurrent() >= deadline { break }
            visited += 1
            queue.append((child, depth + 1))
        }
    }

    guard let targetEl = bestEl, bestScore > 0 else {
        emitJSON(["Updated": false])
        return
    }
    let minVal = copyDouble(targetEl, kAXMinValueAttribute) ?? 0.0
    let maxVal = copyDouble(targetEl, kAXMaxValueAttribute) ?? 1.0
    let lo = min(minVal, maxVal)
    let hi = max(minVal, maxVal)
    let computed: Double
    if normalized {
        let frac = max(0.0, min(1.0, rawTargetVal))
        computed = lo + frac * (hi - lo)
    } else {
        computed = max(lo, min(hi, rawTargetVal))
    }
    let err = AXUIElementSetAttributeValue(targetEl, kAXValueAttribute as CFString, NSNumber(value: computed))
    emitJSON([
        "Updated": err == .success,
        "AppliedValue": computed,
        "MinValue": lo,
        "MaxValue": hi,
    ])
}

let args = CommandLine.arguments
let mode = args.count > 1 ? args[1] : ""
if mode == "move-window" {
    handleMoveWindow(args)
} else if mode == "set-value" {
    handleSetValue()
} else {
    emitJSON(["Error": "unknown_mode"])
}
`.trim();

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
  const deadlineMs = Date.now() + 600;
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
    if (!isPwd && role === 'AXSlider') {
      try {
        const minAttr = el.attributes.byName('AXMinValue').value();
        if (typeof minAttr === 'number' && isFinite(minAttr)) node.MinValue = minAttr;
      } catch (e) {}
      try {
        const maxAttr = el.attributes.byName('AXMaxValue').value();
        if (typeof maxAttr === 'number' && isFinite(maxAttr)) node.MaxValue = maxAttr;
      } catch (e) {}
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
  function warpAndMove(targetPt) {
    $.CGWarpMouseCursorPosition(targetPt);
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, targetPt, btnConst));
  }
  if (action === 'move') {
    warpAndMove(pt);
  } else if (action === 'click' || action === 'doubleClick') {
    warpAndMove(pt);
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
    warpAndMove(pt);
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, downType, pt, btnConst));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, dragType, toPt, btnConst));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, upType, toPt, btnConst));
    $.CGWarpMouseCursorPosition(toPt);
  }
}
`.trim();

const MACOS_SCROLL_JXA = `
ObjC.import('CoreGraphics');
function clamp(n, limit) {
  if (!isFinite(n)) return 0;
  return Math.max(-limit, Math.min(limit, Math.round(n)));
}
function run(argv) {
  // CoreGraphics pixel scroll sign matches planner contract: negative deltaY scrolls DOWN, positive scrolls UP.
  const totalDx = clamp(Number(argv[0] || 0), 2400);
  const totalDy = clamp(Number(argv[1] || 0), 2400);
  if (argv[2] !== '' && argv[3] !== '') {
    const pt = $.CGPointMake(Number(argv[2]), Number(argv[3]));
    $.CGWarpMouseCursorPosition(pt);
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
    delay(0.03);
  }
  if (totalDx === 0 && totalDy === 0) return;
  const maxMag = Math.max(Math.abs(totalDx), Math.abs(totalDy));
  const steps = maxMag < 60 ? 1 : Math.min(8, Math.max(6, Math.round(maxMag / 80)));
  let sentX = 0;
  let sentY = 0;
  for (let i = 1; i <= steps; i++) {
    const targetX = i === steps ? totalDx : Math.round((totalDx * i) / steps);
    const targetY = i === steps ? totalDy : Math.round((totalDy * i) / steps);
    const stepX = targetX - sentX;
    const stepY = targetY - sentY;
    sentX = targetX;
    sentY = targetY;
    if (stepX === 0 && stepY === 0) continue;
    const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 2, stepY, stepX);
    $.CGEventPost($.kCGHIDEventTap, ev);
    if (i < steps) delay(0.015);
  }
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
