/**
 * CLI argument parser and validator for `scripts/release/release-train.mjs`.
 * Pure Node.js stdlib.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

export const VALID_MODES = new Set(['weekly-edge', 'lts-patch', 'lts-cyber-fast-track']);

// Note: `cyber-fast-track-order` runs BEFORE `cut-and-draft-pr` so LTS-First ordering is
// enforced fail-closed before any branch or PR is ever created.
export const ALL_STEPS = Object.freeze([
    'preflight',
    'cyber-fast-track-order',
    'cut-and-draft-pr',
    'prep-version-and-checkpoint',
    'rehearse-back-merge',
    'publish-reconcile',
    'estate-matrix-plan',
    'release-notes-and-comms',
]);

const VALID_LINE_RX = /^(next|main|lts\/\d+(?:\.\d+)?)$/;
const VALID_PARTIAL_RX = /^(\d+)\/(\d+)$/;

export function defaultReceiptDir() {
    if (process.env.MJ_RELEASE_RECEIPT_DIR) {
        return process.env.MJ_RELEASE_RECEIPT_DIR;
    }
    if (process.env.RUNNER_TEMP) {
        return join(process.env.RUNNER_TEMP, 'mj-release-receipts');
    }
    return join(homedir(), '.cache', 'mj-release-receipts');
}

export function parseReleaseTrainArgs(argv) {
    const args = {
        mode: null,
        line: null,
        pinnedSha: null,
        dryRun: false,
        offline: false,
        verifiedPriorWaves: false,
        verifiedEmbargoPublished: false,
        dispatchPublish: false,
        publishRunId: null,
        resume: null,
        receiptDir: defaultReceiptDir(),
        repoRoot: process.cwd(),
        estateManifest: null,
        visibilityPolicy: null,
        onlyStep: null,
        simulatePartialPublish: null,
        publishLogPath: null,
        prepPhase: 'full',
        approvedPrepSha: null,
        allowPendingMetadataSync: false,
        allowMajor: false,
        json: false,
        help: false,
    };

    // Strict value consumption so a missing value before `--dry-run` (or trailing `--step`)
    // NEVER swallows the next flag and converts an intended rehearsal into live execution!
    let i = 0;
    function requireValue(flag) {
        if (i + 1 >= argv.length) {
            throw new Error(`option "${flag}" requires a value`);
        }
        const val = argv[++i];
        if (!val || val.startsWith('-')) {
            throw new Error(`option "${flag}" requires a value (got "${val ?? ''}" — missing value before next flag?)`);
        }
        return val;
    }

    for (i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--help' || a === '-h') {
            args.help = true;
            return args;
        } else if (a === '--mode') {
            args.mode = requireValue(a);
        } else if (a === '--line') {
            args.line = requireValue(a);
        } else if (a === '--pinned-sha') {
            args.pinnedSha = requireValue(a);
        } else if (a === '--dry-run') {
            args.dryRun = true;
        } else if (a === '--offline') {
            args.offline = true;
        } else if (a === '--verified-prior-waves') {
            args.verifiedPriorWaves = true;
        } else if (a === '--verified-embargo-published') {
            args.verifiedEmbargoPublished = true;
        } else if (a === '--dispatch-publish') {
            args.dispatchPublish = true;
        } else if (a === '--publish-run-id') {
            args.publishRunId = requireValue(a);
        } else if (a === '--resume') {
            args.resume = requireValue(a);
        } else if (a === '--receipt-dir') {
            args.receiptDir = requireValue(a);
        } else if (a === '--repo-root') {
            args.repoRoot = requireValue(a);
        } else if (a === '--estate-manifest') {
            args.estateManifest = requireValue(a);
        } else if (a === '--visibility-policy') {
            args.visibilityPolicy = requireValue(a);
        } else if (a === '--step') {
            args.onlyStep = requireValue(a);
        } else if (a === '--simulate-partial-publish') {
            args.simulatePartialPublish = requireValue(a);
        } else if (a === '--publish-log') {
            args.publishLogPath = requireValue(a);
        } else if (a === '--prep-phase') {
            args.prepPhase = requireValue(a);
        } else if (a === '--approved-prep-sha') {
            args.approvedPrepSha = requireValue(a);
        } else if (a === '--allow-pending-metadata-sync') {
            args.allowPendingMetadataSync = true;
        } else if (a === '--allow-major') {
            args.allowMajor = true;
        } else if (a === '--json') {
            args.json = true;
        } else {
            throw new Error(`unknown argument "${a}"`);
        }
    }

    if (!args.mode || !VALID_MODES.has(args.mode)) {
        throw new Error(`--mode is required and must be one of: ${[...VALID_MODES].join(', ')}`);
    }
    if (!args.line || !VALID_LINE_RX.test(args.line)) {
        throw new Error('--line is required and must be "next", "main", or "lts/<N>" (e.g. lts/6.2, lts/6.1, lts/5)');
    }
    if (args.onlyStep && !ALL_STEPS.includes(args.onlyStep)) {
        throw new Error(`--step "${args.onlyStep}" is invalid; expected one of: ${ALL_STEPS.join(', ')}`);
    }
    const VALID_PREP_PHASES = new Set(['full', 'cut-only', 'freeze-checkpoint']);
    if (!VALID_PREP_PHASES.has(args.prepPhase)) {
        throw new Error(`--prep-phase "${args.prepPhase}" is invalid; expected one of: full, cut-only, freeze-checkpoint`);
    }
    if (args.allowPendingMetadataSync && !args.dryRun && args.prepPhase !== 'cut-only') {
        throw new Error(
            '--allow-pending-metadata-sync is only permitted with --dry-run or --prep-phase cut-only (live freeze requires verified Metadata_Sync and PG migration parity)'
        );
    }
    if (args.offline && !args.dryRun) {
        throw new Error('--offline is only permitted with --dry-run (live releases must query npm)');
    }
    if (args.publishRunId !== null && !/^\d+$/.test(args.publishRunId)) {
        throw new Error(`--publish-run-id "${args.publishRunId}" must be a numeric GitHub Actions run ID`);
    }
    if (args.simulatePartialPublish !== null) {
        const m = VALID_PARTIAL_RX.exec(args.simulatePartialPublish);
        if (!m) {
            throw new Error('--simulate-partial-publish must be "<published>/<total>" (e.g. 200/421)');
        }
        const published = Number(m[1]);
        const total = Number(m[2]);
        if (total <= 0 || published < 0 || published > total) {
            throw new Error(`--simulate-partial-publish "${args.simulatePartialPublish}" has out-of-range counts`);
        }
        if (!args.dryRun) {
            throw new Error('--simulate-partial-publish is only permitted with --dry-run');
        }
    }
    if (args.resume !== null && (typeof args.resume !== 'string' || !/^[A-Za-z0-9._-]+$/.test(args.resume))) {
        throw new Error('--resume run-id must contain only alphanumeric, dot, dash, or underscore characters');
    }

    return args;
}

export function formatUsage() {
    return [
        'Usage: node scripts/release/release-train.mjs \\',
        '  --mode weekly-edge|lts-cyber-fast-track \\',
        '  --line next|lts/6.2|lts/6.1|lts/5 \\',
        '  [--pinned-sha <sha>] \\',
        '  [--dry-run] [--offline] \\',
        '  [--verified-prior-waves] [--verified-embargo-published] \\',
        '  [--dispatch-publish] [--publish-run-id <gha-run-id>] \\',
        '  [--resume <run-id>] \\',
        '  [--receipt-dir <path>] \\',
        '  [--estate-manifest <path>] \\',
        '  [--visibility-policy <path>] \\',
        '  [--step <step-name>] \\',
        '  [--simulate-partial-publish <k/N>] \\',
        '  [--publish-log <path>] \\',
        '  [--json]',
    ].join('\n');
}
