#!/usr/bin/env node
/**
 * resolve-build-engineer.mjs
 *
 * Resolves the Build Engineer on Duty for the current (or specified) UTC month from
 * `.github/build-engineer-rotation.json`. Used by `nightly-auto-remediate.yml` to assign
 * auto-remediation PRs and backstop-alarm triage comments to the on-duty build engineer.
 *
 * Resolution precedence:
 *   1. `monthOverrides["YYYY-MM"]` (explicit one-month override for PTO/holiday swaps)
 *   2. `defaultMonthlyRotation["1".."12"]` (recurring calendar-month rotation)
 *   3. `fallbackAssignees` (never fails silently or leaves a PR unassigned)
 *
 * Usage:
 *   node .github/scripts/resolve-build-engineer.mjs [--date YYYY-MM-DD] [--config path] [--format json|login|github-output]
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_ROTATION_PATH = resolve(REPO_ROOT, '.github', 'build-engineer-rotation.json');

const HARDCODED_FALLBACK = ['cadam11', 'rkihm-BC'];

/**
 * Parse a date input (Date or ISO string) into `{ year, monthNumber, monthKey }` in UTC.
 *
 * @param {Date | string} [input]
 * @returns {{ year: number, monthNumber: number, monthKey: string }}
 */
export function ParseUtcMonth(input = new Date()) {
    const date = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(date.getTime())) {
        throw new Error(`Invalid date value: "${String(input)}"`);
    }
    const year = date.getUTCFullYear();
    const monthNumber = date.getUTCMonth() + 1;
    const monthKey = `${year}-${String(monthNumber).padStart(2, '0')}`;
    return { year, monthNumber, monthKey };
}

/**
 * Normalize a rotation entry (`{ primary, backup? }` or string login) into a deduplicated list.
 *
 * @param {unknown} entry
 * @returns {{ primary: string, backup: string, assignees: string[] } | null}
 */
function normalizeEntry(entry) {
    if (typeof entry === 'string' && entry.trim()) {
        const primary = entry.trim();
        return { primary, backup: '', assignees: [primary] };
    }
    if (entry && typeof entry === 'object' && typeof entry.primary === 'string' && entry.primary.trim()) {
        const primary = entry.primary.trim();
        const backup = typeof entry.backup === 'string' ? entry.backup.trim() : '';
        const assignees = backup && backup !== primary ? [primary, backup] : [primary];
        return { primary, backup, assignees };
    }
    return null;
}

/**
 * Resolve the on-duty build engineer from a parsed rotation config for a given UTC date.
 *
 * @param {Record<string, unknown> | null | undefined} config
 * @param {Date | string} [dateInput]
 * @returns {{ monthKey: string, monthNumber: number, primary: string, backup: string, assignees: string[], source: 'override' | 'monthly' | 'fallback' }}
 */
export function ResolveBuildEngineer(config, dateInput = new Date()) {
    const { monthKey, monthNumber } = ParseUtcMonth(dateInput);

    const overrides = config?.monthOverrides;
    if (overrides && typeof overrides === 'object' && monthKey in overrides) {
        const normalized = normalizeEntry(overrides[monthKey]);
        if (normalized) {
            return { monthKey, monthNumber, ...normalized, source: 'override' };
        }
    }

    const monthly = config?.defaultMonthlyRotation;
    if (monthly && typeof monthly === 'object') {
        const raw = monthly[String(monthNumber)] ?? monthly[String(monthNumber).padStart(2, '0')];
        const normalized = normalizeEntry(raw);
        if (normalized) {
            return { monthKey, monthNumber, ...normalized, source: 'monthly' };
        }
    }

    const fallbacks = Array.isArray(config?.fallbackAssignees)
        ? config.fallbackAssignees.map((x) => String(x).trim()).filter(Boolean)
        : [];
    const assignees = fallbacks.length > 0 ? [...new Set(fallbacks)] : [...HARDCODED_FALLBACK];

    return {
        monthKey,
        monthNumber,
        primary: assignees[0],
        backup: assignees[1] ?? '',
        assignees,
        source: 'fallback',
    };
}

/**
 * Load config from disk and resolve; falls back safely on missing/malformed JSON.
 *
 * @param {{ configPath?: string, dateInput?: Date | string }} [opts]
 */
export function ResolveFromFile(opts = {}) {
    const configPath = opts.configPath ?? DEFAULT_ROTATION_PATH;
    let config = null;
    try {
        config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (err) {
        console.warn(`::warning::resolve-build-engineer: failed to load ${configPath} (${err.message}); using fallback assignees.`);
    }
    return ResolveBuildEngineer(config, opts.dateInput);
}

function main() {
    const args = process.argv.slice(2);
    let configPath = DEFAULT_ROTATION_PATH;
    let dateInput = new Date();
    let format = 'json';

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--date' && i + 1 < args.length) dateInput = args[++i];
        else if (arg.startsWith('--date=')) dateInput = arg.slice('--date='.length);
        else if (arg === '--config' && i + 1 < args.length) configPath = resolve(args[++i]);
        else if (arg.startsWith('--config=')) configPath = resolve(arg.slice('--config='.length));
        else if (arg === '--format' && i + 1 < args.length) format = args[++i];
        else if (arg.startsWith('--format=')) format = arg.slice('--format='.length);
        else {
            console.error(`::error::resolve-build-engineer: unknown argument "${arg}"`);
            process.exit(2);
        }
    }

    const resolved = ResolveFromFile({ configPath, dateInput });

    if (format === 'login') {
        console.log(resolved.primary);
    } else if (format === 'github-output') {
        const lines = [
            `primary=${resolved.primary}`,
            `backup=${resolved.backup}`,
            `assignees=${resolved.assignees.join(',')}`,
            `month_key=${resolved.monthKey}`,
            `source=${resolved.source}`,
        ].join('\n') + '\n';
        if (process.env.GITHUB_OUTPUT) {
            appendFileSync(process.env.GITHUB_OUTPUT, lines, 'utf8');
        }
        process.stdout.write(lines);
    } else {
        console.log(JSON.stringify(resolved, null, 2));
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
