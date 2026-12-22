/**
 * @fileoverview Shared `execFile` (`shell: false`) command runner and JSON parsing helpers
 * used across macOS, Windows, and Linux native desktop control backends.
 */

import { execFile } from 'node:child_process';
import type { JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';
import type { DisplayBounds } from '../contracts/electron-host.js';
import type {
    DesktopAccessibilityNode,
    DesktopActiveWindowInfo,
    DesktopControlCommandOptions,
    DesktopControlCommandResult,
    DesktopControlCommandRunner,
    DesktopCursorPoint,
} from './desktop-control-contracts.js';

/** Default bounded accessibility tree traversal depth to avoid runaway OS IPC. */
export const DEFAULT_AX_MAX_DEPTH = 4; // Bounded accessibility tree traversal depth to avoid runaway OS IPC

const DEFAULT_COMMAND_TIMEOUT_MS = 10_000; // 10s upper bound for OS accessibility/input helper commands
const MAX_COMMAND_BUFFER_BYTES = 16 * 1024 * 1024; // 16 MB stdout cap for accessibility trees and raw binary captures

/**
 * Production {@link DesktopControlCommandRunner} backed by `node:child_process.execFile`
 * with `shell: false` (never invokes a shell). Supports raw binary stdout via `BinaryStdout: true`.
 */
export class NodeProcessCommandRunner implements DesktopControlCommandRunner {
    public async Run(
        command: string,
        args: readonly string[],
        options: DesktopControlCommandOptions = {}
    ): Promise<DesktopControlCommandResult> {
        if (options.BinaryStdout) {
            return this.runBinary(command, args, options);
        }
        return this.runText(command, args, options);
    }

    private runText(
        command: string,
        args: readonly string[],
        options: DesktopControlCommandOptions
    ): Promise<DesktopControlCommandResult> {
        return new Promise((resolveRun) => {
            const child = execFile(
                command,
                [...args],
                {
                    timeout: options.TimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
                    maxBuffer: MAX_COMMAND_BUFFER_BYTES,
                    shell: false,
                    encoding: 'utf8',
                    ...(options.Env ? { env: { ...process.env, ...options.Env } } : {}),
                },
                (err, stdout, stderr) => {
                    resolveRun({
                        ExitCode: resolveExitCode(err),
                        Stdout: typeof stdout === 'string' ? stdout : '',
                        Stderr: typeof stderr === 'string' ? stderr : err?.message ?? '',
                    });
                }
            );
            writeChildStdin(child, options.Input);
        });
    }

    private runBinary(
        command: string,
        args: readonly string[],
        options: DesktopControlCommandOptions
    ): Promise<DesktopControlCommandResult> {
        return new Promise((resolveRun) => {
            const child = execFile(
                command,
                [...args],
                {
                    timeout: options.TimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
                    maxBuffer: MAX_COMMAND_BUFFER_BYTES,
                    shell: false,
                    encoding: 'buffer',
                    ...(options.Env ? { env: { ...process.env, ...options.Env } } : {}),
                },
                (err, stdout, stderr) => {
                    const bytes = Buffer.isBuffer(stdout) ? new Uint8Array(stdout) : new Uint8Array(0);
                    const errText = Buffer.isBuffer(stderr)
                        ? stderr.toString('utf8')
                        : err?.message ?? '';
                    resolveRun({
                        ExitCode: resolveExitCode(err),
                        Stdout: '',
                        Stderr: errText,
                        StdoutBytes: bytes,
                    });
                }
            );
            writeChildStdin(child, options.Input);
        });
    }
}

/** Strips unsafe characters from a key or modifier identifier before forwarding to OS helpers. */
export function SanitizeKeyIdentifier(raw: string): string {
    return (raw ?? '').trim().replace(/[^A-Za-z0-9_+.-]/g, '');
}

/** Parses a JSON-encoded {@link DesktopActiveWindowInfo} object emitted by a platform helper script. */
export function ParseActiveWindowJson(stdout: string): DesktopActiveWindowInfo {
    const parsed = JSON.parse(stdout.trim()) as Record<string, RuntimeValue>;
    return mapWindowRecord(parsed);
}

/** Parses a JSON-encoded array of visible {@link DesktopActiveWindowInfo} descriptors. */
export function ParseVisibleWindowsJson(stdout: string): DesktopActiveWindowInfo[] {
    try {
        const parsed = JSON.parse(stdout.trim()) as JsonValue;
        if (!Array.isArray(parsed)) {
            return [];
        }
        const results: DesktopActiveWindowInfo[] = [];
        for (const item of parsed) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
                results.push(mapWindowRecord(item as Record<string, RuntimeValue>));
            }
        }
        return results;
    } catch {
        return [];
    }
}

/** Parses a JSON-encoded {@link DesktopAccessibilityNode} tree emitted by a platform helper script. */
export function ParseAccessibilityNodeJson(stdout: string): DesktopAccessibilityNode | null {
    try {
        const parsed = JSON.parse(stdout.trim()) as RuntimeValue;
        return mapAccessibilityNodeRecord(parsed);
    } catch {
        return null;
    }
}

function mapAccessibilityNodeRecord(raw: RuntimeValue): DesktopAccessibilityNode | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const rec = raw as Record<string, RuntimeValue>;
    const role = rec['Role'];
    if (typeof role !== 'string' || !role) {
        return null;
    }
    const bounds = parseOptionalBounds(rec['Bounds']);
    const rawChildren = rec['Children'];
    const children: DesktopAccessibilityNode[] = [];
    if (Array.isArray(rawChildren)) {
        for (const child of rawChildren) {
            const mapped = mapAccessibilityNodeRecord(child);
            if (mapped) {
                children.push(mapped);
            }
        }
    }
    return {
        Role: role,
        ...(typeof rec['Subrole'] === 'string' && rec['Subrole'] ? { Subrole: rec['Subrole'] } : {}),
        ...(typeof rec['Name'] === 'string' && rec['Name'] ? { Name: rec['Name'] } : {}),
        ...(typeof rec['Description'] === 'string' && rec['Description'] ? { Description: rec['Description'] } : {}),
        ...(typeof rec['Value'] === 'string' && rec['Value'] ? { Value: rec['Value'] } : {}),
        ...(typeof rec['Enabled'] === 'boolean' ? { Enabled: rec['Enabled'] } : {}),
        ...(typeof rec['Focused'] === 'boolean' ? { Focused: rec['Focused'] } : {}),
        ...(typeof rec['Selected'] === 'boolean' ? { Selected: rec['Selected'] } : {}),
        ...(typeof rec['IsPasswordField'] === 'boolean' ? { IsPasswordField: rec['IsPasswordField'] } : {}),
        ...(bounds ? { Bounds: bounds } : {}),
        ...(children.length > 0 ? { Children: children } : {}),
    };
}

/** Parses a JSON-encoded `{ X, Y }` cursor point emitted by a platform helper script. */
export function ParseCursorPointJson(stdout: string): DesktopCursorPoint | null {
    try {
        const parsed = JSON.parse(stdout.trim()) as Record<string, RuntimeValue>;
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

function mapWindowRecord(parsed: Record<string, RuntimeValue>): DesktopActiveWindowInfo {
    const bounds = parseOptionalBounds(parsed['Bounds']);
    return {
        AppName: typeof parsed['AppName'] === 'string' ? parsed['AppName'] : '',
        ...(typeof parsed['BundleId'] === 'string' && parsed['BundleId'] ? { BundleId: parsed['BundleId'] } : {}),
        ...(typeof parsed['ProcessName'] === 'string' && parsed['ProcessName']
            ? { ProcessName: parsed['ProcessName'] }
            : {}),
        ...(typeof parsed['ProcessId'] === 'number' && Number.isFinite(parsed['ProcessId'])
            ? { ProcessId: parsed['ProcessId'] }
            : {}),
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
        ...(bounds ? { Bounds: bounds } : {}),
    };
}

function parseOptionalBounds(raw: RuntimeValue): DisplayBounds | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const rec = raw as Record<string, RuntimeValue>;
    const x = rec['X'];
    const y = rec['Y'];
    const width = rec['Width'];
    const height = rec['Height'];
    if (
        typeof x === 'number' &&
        Number.isFinite(x) &&
        typeof y === 'number' &&
        Number.isFinite(y) &&
        typeof width === 'number' &&
        Number.isFinite(width) &&
        width > 0 &&
        typeof height === 'number' &&
        Number.isFinite(height) &&
        height > 0
    ) {
        return { X: x, Y: y, Width: width, Height: height };
    }
    return undefined;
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

function writeChildStdin(child: ReturnType<typeof execFile>, input: string | undefined): void {
    if (input !== undefined && child.stdin) {
        child.stdin.write(input);
        child.stdin.end();
    }
}
