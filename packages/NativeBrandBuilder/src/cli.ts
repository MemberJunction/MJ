#!/usr/bin/env node
/**
 * @fileoverview `mj-native-brand` CLI for validating, Brand-Kit syncing, and stamping
 * white-label native mobile (`MobileApp`) and desktop (`DesktopApp`) configurations.
 *
 * Commands:
 *   mj-native-brand validate <config.json> [--json]
 *   mj-native-brand sync-brand-kit <config.json> --api <url> [--app-slug <slug>] [--brand-kit-id <id>] [--token <jwt>] [--out <file>] [--dry-run] [--json]
 *   mj-native-brand stamp <config.json> --target mobile|desktop|extension|all --out <dir> [--json]
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ValidateNativeBrandConfigSafe,
    type BrandStampTarget,
} from './BrandAppSchema.js';
import { SyncBrandKitFromApi, type SyncFetchFn } from './BrandKitSync.js';
import { StampNativeBrand } from './NativeBrandStamper.js';

/** Supported `mj-native-brand` CLI subcommands. */
export type MjNativeBrandCommand = 'validate' | 'sync-brand-kit' | 'stamp' | 'help';

/** Parsed command-line arguments for `mj-native-brand`. */
export interface MjNativeBrandCliArgs {
    readonly Command: MjNativeBrandCommand;
    readonly ConfigPath?: string;
    readonly ApiUrl?: string;
    readonly AppSlug?: string;
    readonly BrandKitId?: string;
    readonly AuthToken?: string;
    readonly Target: BrandStampTarget;
    readonly OutputPath?: string;
    readonly DryRun: boolean;
    readonly JsonOutput: boolean;
}

/** Structured outcome returned by {@link RunMjNativeBrandCli}. */
export interface MjNativeBrandCliOutcome {
    readonly ExitCode: number;
    readonly Output: string;
    readonly ErrorMessage?: string;
}

const VALID_TARGETS: ReadonlySet<string> = new Set(['mobile', 'desktop', 'extension', 'all']);

const USAGE_TEXT = [
    'Usage:',
    '  mj-native-brand validate <config.json> [--json]',
    '  mj-native-brand sync-brand-kit <config.json> --api <url> [--app-slug <slug>] [--brand-kit-id <id>] [--token <jwt>] [--out <file>] [--dry-run] [--json]',
    '  mj-native-brand stamp <config.json> --target mobile|desktop|extension|all --out <dir> [--json]',
].join('\n');

/**
 * Parses CLI arguments passed to `mj-native-brand`.
 */
export function ParseMjNativeBrandArgs(argv: readonly string[]): MjNativeBrandCliArgs {
    if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
        return { Command: 'help', Target: 'all', DryRun: false, JsonOutput: false };
    }

    const rawCmd = argv[0];
    const command: MjNativeBrandCommand =
        rawCmd === 'validate' || rawCmd === 'sync-brand-kit' || rawCmd === 'stamp'
            ? rawCmd
            : 'help';

    let configPath: string | undefined;
    let apiUrl: string | undefined;
    let appSlug: string | undefined;
    let brandKitId: string | undefined;
    let authToken: string | undefined;
    let target: BrandStampTarget = 'all';
    let outputPath: string | undefined;
    let dryRun = false;
    let jsonOutput = false;

    for (let i = 1; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--api' && argv[i + 1]) {
            apiUrl = argv[++i];
        } else if (arg.startsWith('--api=')) {
            apiUrl = arg.slice('--api='.length);
        } else if (arg === '--app-slug' && argv[i + 1]) {
            appSlug = argv[++i];
        } else if (arg.startsWith('--app-slug=')) {
            appSlug = arg.slice('--app-slug='.length);
        } else if (arg === '--brand-kit-id' && argv[i + 1]) {
            brandKitId = argv[++i];
        } else if (arg.startsWith('--brand-kit-id=')) {
            brandKitId = arg.slice('--brand-kit-id='.length);
        } else if (arg === '--token' && argv[i + 1]) {
            authToken = argv[++i];
        } else if (arg.startsWith('--token=')) {
            authToken = arg.slice('--token='.length);
        } else if ((arg === '--target' || arg === '-t') && argv[i + 1]) {
            const rawTarget = argv[++i].toLowerCase();
            if (!VALID_TARGETS.has(rawTarget)) {
                throw new Error(`Invalid --target "${rawTarget}". Expected mobile, desktop, extension, or all.`);
            }
            target = rawTarget as BrandStampTarget;
        } else if (arg.startsWith('--target=')) {
            const rawTarget = arg.slice('--target='.length).toLowerCase();
            if (!VALID_TARGETS.has(rawTarget)) {
                throw new Error(`Invalid --target "${rawTarget}". Expected mobile, desktop, extension, or all.`);
            }
            target = rawTarget as BrandStampTarget;
        } else if ((arg === '--out' || arg === '-o') && argv[i + 1]) {
            outputPath = argv[++i];
        } else if (arg.startsWith('--out=')) {
            outputPath = arg.slice('--out='.length);
        } else if (arg === '--dry-run') {
            dryRun = true;
        } else if (arg === '--json') {
            jsonOutput = true;
        } else if (!arg.startsWith('-') && !configPath) {
            configPath = arg;
        }
    }

    return {
        Command: command,
        ...(configPath ? { ConfigPath: configPath } : {}),
        ...(apiUrl ? { ApiUrl: apiUrl } : {}),
        ...(appSlug ? { AppSlug: appSlug } : {}),
        ...(brandKitId ? { BrandKitId: brandKitId } : {}),
        ...(authToken ? { AuthToken: authToken } : {}),
        Target: target,
        ...(outputPath ? { OutputPath: outputPath } : {}),
        DryRun: dryRun,
        JsonOutput: jsonOutput,
    };
}

function runValidateCommand(args: MjNativeBrandCliArgs): MjNativeBrandCliOutcome {
    if (!args.ConfigPath) {
        return { ExitCode: 1, Output: '', ErrorMessage: `Missing <config.json>.\n${USAGE_TEXT}` };
    }
    const resolved = path.resolve(args.ConfigPath);
    if (!fs.existsSync(resolved)) {
        return { ExitCode: 1, Output: '', ErrorMessage: `Brand config file not found: ${resolved}` };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ExitCode: 1, Output: '', ErrorMessage: `Invalid JSON in ${resolved}: ${msg}` };
    }

    const result = ValidateNativeBrandConfigSafe(parsed);
    if (!result.Valid || !result.Config) {
        const output = args.JsonOutput
            ? JSON.stringify({ valid: false, path: resolved, errors: result.Errors }, null, 2)
            : '';
        return {
            ExitCode: 1,
            Output: output,
            ErrorMessage: `Validation failed for ${resolved}:\n  - ${result.Errors.join('\n  - ')}`,
        };
    }

    const payload = {
        valid: true,
        path: resolved,
        slug: result.Config.slug,
        displayName: result.Config.displayName,
        distributionTier: result.Config.distributionTier,
        urlScheme: result.Config.identity.urlScheme,
        iosBundleIdentifier: result.Config.identity.ios.bundleIdentifier,
        androidPackage: result.Config.identity.android.package,
        desktopAppId: result.Config.identity.desktop.appId,
        mobileChannel: result.Config.updates.mobileChannel,
    };
    const text = args.JsonOutput
        ? JSON.stringify(payload, null, 2)
        : `Valid native brand config: ${payload.displayName} (${payload.slug}) [tier=${payload.distributionTier}, scheme=${payload.urlScheme}, ios=${payload.iosBundleIdentifier}, desktop=${payload.desktopAppId}]`;
    return { ExitCode: 0, Output: text };
}

async function runSyncBrandKitCommand(
    args: MjNativeBrandCliArgs,
    fetchFn?: SyncFetchFn
): Promise<MjNativeBrandCliOutcome> {
    if (!args.ConfigPath) {
        return { ExitCode: 1, Output: '', ErrorMessage: `Missing <config.json>.\n${USAGE_TEXT}` };
    }
    if (!args.ApiUrl) {
        return { ExitCode: 1, Output: '', ErrorMessage: `Missing --api <url>.\n${USAGE_TEXT}` };
    }

    const syncResult = await SyncBrandKitFromApi({
        ConfigPath: args.ConfigPath,
        ApiUrl: args.ApiUrl,
        AppSlug: args.AppSlug,
        BrandKitId: args.BrandKitId,
        AuthToken: args.AuthToken ?? process.env.MJ_API_TOKEN,
        OutputPath: args.OutputPath,
        DryRun: args.DryRun,
        FetchFn: fetchFn,
    });

    const payload = {
        synced: true,
        slug: syncResult.UpdatedConfig.slug,
        sourceEndpoint: syncResult.SourceEndpoint,
        updatedFields: syncResult.UpdatedFields,
        writtenPath: syncResult.WrittenPath,
    };
    const text = args.JsonOutput
        ? JSON.stringify(payload, null, 2)
        : `Synced brand kit for ${payload.slug} from ${payload.sourceEndpoint} (${payload.updatedFields.length} field(s) updated${payload.writtenPath ? ` -> ${payload.writtenPath}` : ' [dry-run]'})`;
    return { ExitCode: 0, Output: text };
}

function runStampCommand(args: MjNativeBrandCliArgs): MjNativeBrandCliOutcome {
    if (!args.ConfigPath) {
        return { ExitCode: 1, Output: '', ErrorMessage: `Missing <config.json>.\n${USAGE_TEXT}` };
    }
    if (!args.OutputPath) {
        return { ExitCode: 1, Output: '', ErrorMessage: `Missing --out <dir>.\n${USAGE_TEXT}` };
    }

    const stampResult = StampNativeBrand({
        ConfigSource: args.ConfigPath,
        Target: args.Target,
        OutputDir: args.OutputPath,
    });

    const payload = {
        stamped: true,
        slug: stampResult.StampedConfig.slug,
        displayName: stampResult.StampedConfig.displayName,
        target: stampResult.StampedConfig.target,
        stampedConfigPath: stampResult.StampedConfigPath,
        themeCssPath: stampResult.ThemeCssPath,
        desktopRuntimeConfigPath: stampResult.DesktopRuntimeConfigPath ?? null,
        openAppsManifestPath: stampResult.OpenAppsManifestPath ?? null,
        extensionBrandProfilePath: stampResult.ExtensionBrandProfilePath ?? null,
        extensionManifestPath: stampResult.ExtensionManifestPath ?? null,
        generatedFileCount: stampResult.GeneratedFiles.length,
    };
    const text = args.JsonOutput
        ? JSON.stringify(payload, null, 2)
        : `Stamped ${payload.displayName} (${payload.slug}) [target=${payload.target}] -> ${payload.stampedConfigPath} (${payload.generatedFileCount} files)`;
    return { ExitCode: 0, Output: text };
}

/**
 * Programmatic entry point for `mj-native-brand` CLI execution.
 */
export async function RunMjNativeBrandCli(
    argv: readonly string[],
    deps: { readonly FetchFn?: SyncFetchFn } = {}
): Promise<MjNativeBrandCliOutcome> {
    try {
        const parsed = ParseMjNativeBrandArgs(argv);
        if (parsed.Command === 'help') {
            return { ExitCode: 0, Output: USAGE_TEXT };
        }
        if (parsed.Command === 'validate') {
            return runValidateCommand(parsed);
        }
        if (parsed.Command === 'sync-brand-kit') {
            return await runSyncBrandKitCommand(parsed, deps.FetchFn);
        }
        return runStampCommand(parsed);
    } catch (err) {
        return {
            ExitCode: 1,
            Output: '',
            ErrorMessage: err instanceof Error ? err.message : String(err),
        };
    }
}

function isExecutedDirectly(): boolean {
    if (typeof process === 'undefined' || !Array.isArray(process.argv) || !process.argv[1]) {
        return false;
    }
    try {
        const currentFile = fs.realpathSync(fileURLToPath(import.meta.url));
        const invokedFile = fs.realpathSync(process.argv[1]);
        return currentFile === invokedFile;
    } catch {
        return (
            process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('mj-native-brand')
        );
    }
}

if (isExecutedDirectly()) {
    RunMjNativeBrandCli(process.argv.slice(2))
        .then((outcome) => {
            if (outcome.Output.length > 0) {
                console.log(outcome.Output);
            }
            if (outcome.ExitCode !== 0 && outcome.ErrorMessage) {
                console.error(outcome.ErrorMessage);
            }
            process.exit(outcome.ExitCode);
        })
        .catch((err: unknown) => {
            console.error(err instanceof Error ? err.message : String(err));
            process.exit(1);
        });
}
