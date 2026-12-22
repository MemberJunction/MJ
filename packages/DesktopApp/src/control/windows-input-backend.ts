/**
 * @fileoverview Windows native desktop input & accessibility backend using PowerShell +
 * Win32 P/Invoke (`user32.dll` `SendInput` / `OpenInputDesktop` / `EnumWindows` / `WindowFromPoint`)
 * and `UIAutomationClient` (`TreeWalker::ControlViewWalker` / `AutomationElement::FromPoint`).
 *
 * Fails closed whenever UAC / Secure Desktop is active.
 */

import type { DesktopPlatform, DisplayBounds, ElectronScreenHost } from '../contracts/electron-host.js';
import {
    DesktopControlPermissionError,
    type DesktopAccessibilityNode,
    type DesktopActiveWindowInfo,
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
} from './command-runner.js';

/** Configuration constructing {@link WindowsDesktopInputBackend}. */
export interface WindowsDesktopInputBackendConfig {
    readonly ScreenHost?: ElectronScreenHost;
    readonly CommandRunner?: DesktopControlCommandRunner;
}

const WINDOWS_SPECIAL_VIRTUAL_KEYS: Readonly<Record<string, number>> = Object.freeze({
    backspace: 0x08,
    tab: 0x09,
    enter: 0x0d,
    return: 0x0d,
    shift: 0x10,
    ctrl: 0x11,
    control: 0x11,
    alt: 0x12,
    option: 0x12,
    pause: 0x13,
    capslock: 0x14,
    escape: 0x1b,
    esc: 0x1b,
    space: 0x20,
    pageup: 0x21,
    pagedown: 0x22,
    end: 0x23,
    home: 0x24,
    arrowleft: 0x25,
    left: 0x25,
    arrowup: 0x26,
    up: 0x26,
    arrowright: 0x27,
    right: 0x27,
    arrowdown: 0x28,
    down: 0x28,
    insert: 0x2d,
    delete: 0x2e,
    del: 0x2e,
    meta: 0x5b,
    win: 0x5b,
    super: 0x5b,
    command: 0x5b,
    cmd: 0x5b,
    f1: 0x70,
    f2: 0x71,
    f3: 0x72,
    f4: 0x73,
    f5: 0x74,
    f6: 0x75,
    f7: 0x76,
    f8: 0x77,
    f9: 0x78,
    f10: 0x79,
    f11: 0x7a,
    f12: 0x7b,
    '+': 0xbb,
    plus: 0xbb,
    equal: 0xbb,
    '-': 0xbd,
    minus: 0xbd,
    '.': 0xbe,
    period: 0xbe,
    ',': 0xbc,
    comma: 0xbc,
    '/': 0xbf,
    slash: 0xbf,
    ';': 0xba,
    semicolon: 0xba,
    '[': 0xdb,
    ']': 0xdd,
    '\\': 0xdc,
    '`': 0xc0,
});

/**
 * Resolves a cross-platform key identifier (`Enter`, `Tab`, `Escape`, `ArrowUp`, `F1`..`F12`, `+`, `a`..`z`, `0`..`9`)
 * to its Win32 `SendInput` virtual-key (`VK_*`) code.
 */
export function ResolveWindowsVirtualKeyCode(key: string): number | null {
    const trimmed = (key ?? '').trim();
    if (!trimmed) {
        return null;
    }
    const lower = trimmed.toLowerCase();
    if (lower in WINDOWS_SPECIAL_VIRTUAL_KEYS) {
        return WINDOWS_SPECIAL_VIRTUAL_KEYS[lower];
    }
    if (trimmed.length === 1) {
        const upperCode = trimmed.toUpperCase().charCodeAt(0);
        if ((upperCode >= 0x30 && upperCode <= 0x39) || (upperCode >= 0x41 && upperCode <= 0x5a)) {
            return upperCode;
        }
    }
    return null;
}

/**
 * Maps cross-platform modifier names (`Shift`, `Alt`, `Control`, `ControlOrMeta`, `Meta`/`Win`)
 * to deduplicated Win32 virtual-key (`VK_*`) codes.
 */
export function ResolveWindowsModifierKeyCodes(modifiers: readonly string[]): number[] {
    const codes: number[] = [];
    for (const rawMod of modifiers) {
        const lower = SanitizeKeyIdentifier(rawMod).toLowerCase();
        let vk: number | null = null;
        if (lower === 'shift') {
            vk = 0x10;
        } else if (lower === 'ctrl' || lower === 'control' || lower === 'controlormeta') {
            vk = 0x11;
        } else if (lower === 'alt' || lower === 'option') {
            vk = 0x12;
        } else if (lower === 'meta' || lower === 'win' || lower === 'super' || lower === 'command' || lower === 'cmd') {
            vk = 0x5b;
        }
        if (vk !== null && !codes.includes(vk)) {
            codes.push(vk);
        }
    }
    return codes;
}

/**
 * Windows native desktop input & accessibility backend using Win32 `SendInput`,
 * `OpenInputDesktop`, and `UIAutomationClient`. Fails closed whenever UAC / Secure Desktop is active.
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
        return ParseActiveWindowJson(res.Stdout);
    }

    public async GetVisibleWindows(): Promise<readonly DesktopActiveWindowInfo[]> {
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_VISIBLE_WINDOWS_PS,
        ]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return [];
        }
        return ParseVisibleWindowsJson(res.Stdout);
    }

    public async GetTargetAtPoint(x: number, y: number): Promise<DesktopActiveWindowInfo | null> {
        await this.assertInteractiveDesktop();
        const payload = JSON.stringify({ X: Math.round(x), Y: Math.round(y) });
        const res = await this.runner.Run(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TARGET_AT_POINT_PS],
            { Input: payload }
        );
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
        await this.assertInteractiveDesktop();
        const boundedDepth = Math.min(8, Math.max(1, Math.floor(maxDepth)));
        const res = await this.runner.Run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            WINDOWS_UIA_TREE_PS.replace('__MAX_DEPTH__', () => String(boundedDepth)),
        ]);
        if (res.ExitCode !== 0 || !res.Stdout.trim()) {
            return null;
        }
        return ParseAccessibilityNodeJson(res.Stdout);
    }

    /** Safe cross-platform no-op until native Win32 SetWindowPos relocation is implemented. */
    public async MoveActiveWindowToDisplay(_bounds: DisplayBounds, _excludeProcessId?: number): Promise<boolean> {
        return false;
    }

    /** Safe cross-platform no-op until native UIA RangeValuePattern setting is implemented. */
    public async SetElementValue(_request: DesktopElementValueRequest): Promise<DesktopElementValueResult> {
        return { Updated: false };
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
        return ParseCursorPointJson(res.Stdout);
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
        const sanitizedKey = SanitizeKeyIdentifier(key);
        const virtualKey = ResolveWindowsVirtualKeyCode(sanitizedKey);
        const modifierVirtualKeys = ResolveWindowsModifierKeyCodes(modifiers);
        if (virtualKey === null && sanitizedKey.length === 0) {
            return;
        }
        const payload = JSON.stringify({
            Key: sanitizedKey,
            VirtualKey: virtualKey,
            ModifierVirtualKeys: modifierVirtualKeys,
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

// ─── Embedded Windows PowerShell / Win32 SendInput Helper Scripts ────────────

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
[StructLayout(LayoutKind.Sequential)] public struct MJ_RECT { public int Left; public int Top; public int Right; public int Bottom; }
public static class MjWinInfo {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out MJ_RECT rect);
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
$rect = New-Object MJ_RECT;
$bounds = $null;
if ([MjWinInfo]::GetWindowRect($h, [ref]$rect) -and ($rect.Right -gt $rect.Left) -and ($rect.Bottom -gt $rect.Top)) {
  $bounds = @{ X=$rect.Left; Y=$rect.Top; Width=($rect.Right - $rect.Left); Height=($rect.Bottom - $rect.Top) };
}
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
@{ AppName=($proc.ProcessName); ProcessName=$procName; ProcessId=[int]$pidOut; WindowTitle=$sb.ToString(); IsSecureDesktop=$false; FocusedElementRole=$role; FocusedElementLabel=$label; IsFocusedElementPassword=$isPwd; Bounds=$bounds } | ConvertTo-Json -Compress
`.trim();

const WINDOWS_VISIBLE_WINDOWS_PS = `
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct MJ_VRECT { public int Left; public int Top; public int Right; public int Bottom; }
public static class MjVisibleWins {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out MJ_VRECT rect);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr hDesktop);
  public static List<IntPtr> ListHandles() {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h) && !IsIconic(h)) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
}
"@;
$desk = [MjVisibleWins]::OpenInputDesktop(0, $false, 0x0100);
if ($desk -eq [IntPtr]::Zero) {
  ConvertTo-Json -Compress -InputObject @(@{ AppName='Windows Secure Desktop'; ProcessName='consent.exe'; WindowTitle='User Account Control'; IsSecureDesktop=$true }); exit 0
}
[MjVisibleWins]::CloseDesktop($desk) | Out-Null;
$out = @();
foreach ($h in [MjVisibleWins]::ListHandles()) {
  $rect = New-Object MJ_VRECT;
  if (-not [MjVisibleWins]::GetWindowRect($h, [ref]$rect)) { continue }
  $w = $rect.Right - $rect.Left; $ht = $rect.Bottom - $rect.Top;
  if ($w -le 1 -or $ht -le 1) { continue }
  $sb = New-Object System.Text.StringBuilder 512;
  [MjVisibleWins]::GetWindowText($h, $sb, 512) | Out-Null;
  $title = $sb.ToString();
  [uint32]$pidOut = 0;
  [MjVisibleWins]::GetWindowThreadProcessId($h, [ref]$pidOut) | Out-Null;
  $proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue;
  $appName = if ($proc) { $proc.ProcessName } else { '' };
  $procName = if ($proc) { "$($proc.ProcessName).exe" } else { '' };
  if (-not $title -and -not $appName) { continue }
  $out += @{ AppName=$appName; ProcessName=$procName; ProcessId=[int]$pidOut; WindowTitle=$title; IsSecureDesktop=$false; Bounds=@{ X=$rect.Left; Y=$rect.Top; Width=$w; Height=$ht } };
}
ConvertTo-Json -Compress -InputObject $out
`.trim();

const WINDOWS_TARGET_AT_POINT_PS = `
$pt = [Console]::In.ReadToEnd() | ConvertFrom-Json;
Add-Type -AssemblyName UIAutomationClient,WindowsBase;
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct MJ_POINT { public int X; public int Y; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_PRECT { public int Left; public int Top; public int Right; public int Bottom; }
public static class MjPointHit {
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(MJ_POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out MJ_PRECT rect);
}
"@;
$p = New-Object MJ_POINT; $p.X = [int]$pt.X; $p.Y = [int]$pt.Y;
$rawHwnd = [MjPointHit]::WindowFromPoint($p);
if ($rawHwnd -eq [IntPtr]::Zero) { Write-Output 'null'; exit 0 }
$rootHwnd = [MjPointHit]::GetAncestor($rawHwnd, 2);
if ($rootHwnd -eq [IntPtr]::Zero) { $rootHwnd = $rawHwnd }
$sb = New-Object System.Text.StringBuilder 512;
[MjPointHit]::GetWindowText($rootHwnd, $sb, 512) | Out-Null;
[uint32]$pidOut = 0;
[MjPointHit]::GetWindowThreadProcessId($rootHwnd, [ref]$pidOut) | Out-Null;
$proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue;
$rect = New-Object MJ_PRECT;
$bounds = $null;
if ([MjPointHit]::GetWindowRect($rootHwnd, [ref]$rect) -and ($rect.Right -gt $rect.Left) -and ($rect.Bottom -gt $rect.Top)) {
  $bounds = @{ X=$rect.Left; Y=$rect.Top; Width=($rect.Right - $rect.Left); Height=($rect.Bottom - $rect.Top) };
}
$role = ''; $label = ''; $isPwd = $false;
try {
  $el = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point($p.X, $p.Y)));
  if ($el -ne $null) {
    $role = $el.Current.ControlType.ProgrammaticName;
    $label = $el.Current.Name;
    $isPwd = [bool]$el.Current.IsPassword;
  }
} catch {}
$appName = if ($proc) { $proc.ProcessName } else { '' };
$procName = if ($proc) { "$($proc.ProcessName).exe" } else { '' };
@{ AppName=$appName; ProcessName=$procName; ProcessId=[int]$pidOut; WindowTitle=$sb.ToString(); IsSecureDesktop=$false; FocusedElementRole=$role; FocusedElementLabel=$label; IsFocusedElementPassword=$isPwd; Bounds=$bounds } | ConvertTo-Json -Compress
`.trim();

const WINDOWS_UIA_TREE_PS = `
Add-Type -AssemblyName UIAutomationClient;
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MjUiaFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@;
$maxDepth = __MAX_DEPTH__;
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker;
$hwnd = [MjUiaFg]::GetForegroundWindow();
$root = $null;
if ($hwnd -ne [IntPtr]::Zero) {
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd) } catch {}
}
if ($root -eq $null) {
  try { $root = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
}
if ($root -eq $null) { Write-Output 'null'; exit 0 }
function Walk-UiaNode($el, $depth, $budget) {
  $role = ''; $name = ''; $isPwd = $false; $enabled = $true; $focused = $false; $bounds = $null;
  try { $role = [string]$el.Current.ControlType.ProgrammaticName } catch {}
  try { $name = [string]$el.Current.Name } catch {}
  try { $isPwd = [bool]$el.Current.IsPassword } catch {}
  try { $enabled = [bool]$el.Current.IsEnabled } catch {}
  try { $focused = [bool]$el.Current.HasKeyboardFocus } catch {}
  try {
    $rect = $el.Current.BoundingRectangle;
    if ($rect -ne $null -and -not $rect.IsEmpty -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
      $bounds = @{ X=[int][Math]::Round($rect.X); Y=[int][Math]::Round($rect.Y); Width=[int][Math]::Round($rect.Width); Height=[int][Math]::Round($rect.Height) };
    }
  } catch {}
  $node = @{ Role = $(if ($role) { $role } else { 'ControlType.Custom' }); Name = $name; IsPasswordField = $isPwd; Enabled = $enabled; Focused = $focused };
  if ($bounds -ne $null) { $node.Bounds = $bounds }
  if ($depth -lt $maxDepth -and $budget.Value -gt 0) {
    $children = @();
    $child = $null;
    try { $child = $walker.GetFirstChild($el) } catch {}
    $count = 0;
    while ($child -ne $null -and $count -lt 48 -and $budget.Value -gt 0) {
      $budget.Value--;
      $children += (Walk-UiaNode $child ($depth + 1) $budget);
      $count++;
      try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    }
    if ($children.Count -gt 0) { $node.Children = $children }
  }
  return $node;
}
$nodeBudget = [ref]240;
Walk-UiaNode $root 0 $nodeBudget | ConvertTo-Json -Depth 14 -Compress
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
[StructLayout(LayoutKind.Sequential)] public struct MJ_MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Explicit)] public struct MJ_INPUTUNION { [FieldOffset(0)] public MJ_MOUSEINPUT mi; [FieldOffset(0)] public MJ_KEYBDINPUT ki; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_INPUT { public uint type; public MJ_INPUTUNION U; }
public static class MjSendMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint nInputs, MJ_INPUT[] pInputs, int cbSize);
  public static void SendMouseEvent(uint flags, int data) {
    var inp = new MJ_INPUT[1];
    inp[0].type = 0;
    inp[0].U.mi.dwFlags = flags;
    inp[0].U.mi.mouseData = (uint)data;
    SendInput(1, inp, Marshal.SizeOf(typeof(MJ_INPUT)));
  }
}
"@;
$act = [string]$raw.Action;
$c = $raw.Coords;
$btn = if ($act.Contains(':')) { $act.Split(':')[1] } else { 'left' };
$down = if ($btn -eq 'right') { 0x0008 } elseif ($btn -eq 'middle') { 0x0020 } else { 0x0002 };
$up = if ($btn -eq 'right') { 0x0010 } elseif ($btn -eq 'middle') { 0x0040 } else { 0x0004 };
if ($act -eq 'move') { [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null }
elseif ($act -like 'click:*') {
  [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null;
  [MjSendMouse]::SendMouseEvent($down, 0);
  [MjSendMouse]::SendMouseEvent($up, 0);
}
elseif ($act -like 'doubleClick:*') {
  [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null;
  for ($i=0; $i -lt 2; $i++) {
    [MjSendMouse]::SendMouseEvent($down, 0);
    [MjSendMouse]::SendMouseEvent($up, 0);
  }
}
elseif ($act -like 'drag:*') {
  [MjSendMouse]::SetCursorPos([int]$c[0], [int]$c[1]) | Out-Null;
  [MjSendMouse]::SendMouseEvent($down, 0);
  [MjSendMouse]::SetCursorPos([int]$c[2], [int]$c[3]) | Out-Null;
  [MjSendMouse]::SendMouseEvent($up, 0);
}
elseif ($act -eq 'scroll') {
  if ([int]$c[2] -ge 0 -and [int]$c[3] -ge 0) { [MjSendMouse]::SetCursorPos([int]$c[2], [int]$c[3]) | Out-Null }
  if ([int]$c[1] -ne 0) { [MjSendMouse]::SendMouseEvent(0x0800, [int]$c[1]) }
  if ([int]$c[0] -ne 0) { [MjSendMouse]::SendMouseEvent(0x1000, [int]$c[0]) }
}
`.trim();

const WINDOWS_SEND_UNICODE_TEXT_PS = `
$text = [Console]::In.ReadToEnd();
if ([string]::IsNullOrEmpty($text)) { exit 0 }
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct MJ_UMI { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_UKI { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Explicit)] public struct MJ_UU { [FieldOffset(0)] public MJ_UMI mi; [FieldOffset(0)] public MJ_UKI ki; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_UIN { public uint type; public MJ_UU U; }
public static class MjSendUnicode {
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint nInputs, MJ_UIN[] pInputs, int cbSize);
  public static void SendText(string text) {
    var list = new MJ_UIN[text.Length * 2];
    int idx = 0;
    foreach (char ch in text) {
      list[idx].type = 1; list[idx].U.ki.wScan = (ushort)ch; list[idx].U.ki.dwFlags = 0x0004; idx++;
      list[idx].type = 1; list[idx].U.ki.wScan = (ushort)ch; list[idx].U.ki.dwFlags = 0x0004 | 0x0002; idx++;
    }
    SendInput((uint)list.Length, list, Marshal.SizeOf(typeof(MJ_UIN)));
  }
}
"@;
[MjSendUnicode]::SendText($text)
`.trim();

const WINDOWS_SEND_KEY_PS = `
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json;
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct MJ_KMI { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_KKI { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Explicit)] public struct MJ_KU { [FieldOffset(0)] public MJ_KMI mi; [FieldOffset(0)] public MJ_KKI ki; }
[StructLayout(LayoutKind.Sequential)] public struct MJ_KIN { public uint type; public MJ_KU U; }
public static class MjSendKey {
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint nInputs, MJ_KIN[] pInputs, int cbSize);
  public static void SendCombo(ushort[] mods, ushort vk, char fallbackChar) {
    var inputs = new List<MJ_KIN>();
    foreach (ushort m in mods) {
      var d = new MJ_KIN { type = 1 }; d.U.ki.wVk = m; inputs.Add(d);
    }
    if (vk != 0) {
      var kd = new MJ_KIN { type = 1 }; kd.U.ki.wVk = vk; inputs.Add(kd);
      var ku = new MJ_KIN { type = 1 }; ku.U.ki.wVk = vk; ku.U.ki.dwFlags = 0x0002; inputs.Add(ku);
    } else if (fallbackChar != '\\0') {
      var ud = new MJ_KIN { type = 1 }; ud.U.ki.wScan = (ushort)fallbackChar; ud.U.ki.dwFlags = 0x0004; inputs.Add(ud);
      var uu = new MJ_KIN { type = 1 }; uu.U.ki.wScan = (ushort)fallbackChar; uu.U.ki.dwFlags = 0x0004 | 0x0002; inputs.Add(uu);
    }
    for (int i = mods.Length - 1; i >= 0; i--) {
      var u = new MJ_KIN { type = 1 }; u.U.ki.wVk = mods[i]; u.U.ki.dwFlags = 0x0002; inputs.Add(u);
    }
    if (inputs.Count > 0) {
      SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(MJ_KIN)));
    }
  }
}
"@;
[ushort[]]$mods = @();
if ($payload.ModifierVirtualKeys) {
  $mods = [ushort[]]@($payload.ModifierVirtualKeys | ForEach-Object { [ushort]$_ });
}
[ushort]$vk = if ($payload.VirtualKey -ne $null) { [ushort]$payload.VirtualKey } else { 0 };
[char]$fallback = if ($vk -eq 0 -and $payload.Key -and ([string]$payload.Key).Length -gt 0) { ([string]$payload.Key)[0] } else { [char]0 };
[MjSendKey]::SendCombo($mods, $vk, $fallback)
`.trim();
