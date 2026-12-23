import { ResolveHarborSecurityLimits, type HarborSecurityLimits } from './limits.js';
import type { HarborRewardResult } from './types.js';

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const NUMBER_LINE_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const KEY_VALUE_LINE_REGEX = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/;
const DEFAULT_REWARD_PASS_THRESHOLD = 1; // Standard binary Harbor reward pass threshold when `passed` is omitted

/** Result of parsing a `reward.json` or `reward.txt` payload. */
export interface RewardParseOutcome {
    Ok: boolean;
    Reward?: HarborRewardResult;
    Error?: string;
}

/**
 * Safely parses a Harbor `reward.json` or `reward.txt` string with strict size,
 * depth, finiteness, and prototype-pollution guards.
 */
export function ParseHarborReward(
    content: string,
    fileName: string,
    options?: { Limits?: Partial<HarborSecurityLimits>; PassThreshold?: number },
): RewardParseOutcome {
    const limits = ResolveHarborSecurityLimits(options?.Limits);
    const passThreshold = options?.PassThreshold ?? DEFAULT_REWARD_PASS_THRESHOLD;
    const byteLength = Buffer.byteLength(content, 'utf8');

    if (byteLength > limits.MaxRewardBytes) {
        return {
            Ok: false,
            Error: `Reward file "${fileName}" (${byteLength} bytes) exceeds limit of ${limits.MaxRewardBytes} bytes.`,
        };
    }

    const lowerName = fileName.toLowerCase();
    if (lowerName.endsWith('.json')) {
        return parseRewardJson(content, limits, passThreshold);
    }
    if (lowerName.endsWith('.txt')) {
        return parseRewardText(content, passThreshold);
    }
    return {
        Ok: false,
        Error: `Unsupported reward file extension for "${fileName}". Expected .json or .txt.`,
    };
}

function parseRewardJson(
    content: string,
    limits: HarborSecurityLimits,
    passThreshold: number,
): RewardParseOutcome {
    const trimmed = content.trim();
    if (trimmed.length === 0) {
        return { Ok: false, Error: 'reward.json is empty.' };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed, (key, value: unknown) => {
            if (FORBIDDEN_KEYS.has(key)) {
                throw new Error(`Forbidden prototype key "${key}" in reward.json.`);
            }
            return value;
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { Ok: false, Error: `Invalid reward.json: ${message}` };
    }

    const depthError = checkJsonDepth(parsed, 0, limits.MaxJsonDepth);
    if (depthError) {
        return { Ok: false, Error: depthError };
    }

    if (typeof parsed === 'number') {
        return buildNumericReward('reward.json', parsed, passThreshold);
    }
    if (typeof parsed === 'boolean') {
        return buildNumericReward('reward.json', parsed ? 1 : 0, passThreshold, parsed);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { Ok: false, Error: 'reward.json must be a JSON object, finite number, or boolean.' };
    }
    return buildObjectReward(parsed as Record<string, unknown>, passThreshold);
}

function buildObjectReward(
    obj: Record<string, unknown>,
    passThreshold: number,
): RewardParseOutcome {
    const warnings: string[] = [];
    const aggregate = extractAggregateScore(obj);
    if (aggregate === null || !Number.isFinite(aggregate)) {
        return { Ok: false, Error: 'reward.json must include a finite numeric "aggregate", "reward", or "score" field.' };
    }

    const subscores = extractSubscores(obj, warnings);
    const passed = typeof obj.passed === 'boolean'
        ? obj.passed
        : aggregate >= passThreshold;

    const reward: HarborRewardResult = {
        Format: 'reward.json',
        Aggregate: aggregate,
        Passed: passed,
        Subscores: subscores,
        TaskId: typeof obj.taskId === 'string' ? obj.taskId : undefined,
        SandboxProvider: typeof obj.sandboxProvider === 'string' ? obj.sandboxProvider : undefined,
        NetworkPolicy: typeof obj.networkPolicy === 'string' ? obj.networkPolicy : undefined,
        Warnings: warnings,
    };
    return { Ok: true, Reward: reward };
}

function extractAggregateScore(obj: Record<string, unknown>): number | null {
    if (typeof obj.aggregate === 'number') return obj.aggregate;
    if (typeof obj.reward === 'number') return obj.reward;
    if (typeof obj.score === 'number') return obj.score;
    return null;
}

function extractSubscores(
    obj: Record<string, unknown>,
    warnings: string[],
): Record<string, number> {
    const out: Record<string, number> = Object.create(null) as Record<string, number>;
    const rawSubscores = obj.subscores;
    if (rawSubscores === undefined) {
        return out;
    }
    if (typeof rawSubscores !== 'object' || rawSubscores === null || Array.isArray(rawSubscores)) {
        warnings.push('Ignored non-object "subscores" field in reward.json.');
        return out;
    }
    for (const [key, value] of Object.entries(rawSubscores as Record<string, unknown>)) {
        if (FORBIDDEN_KEYS.has(key)) {
            continue;
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
            out[key] = value;
        } else {
            warnings.push(`Ignored non-numeric subscore "${key}".`);
        }
    }
    return out;
}

function parseRewardText(content: string, passThreshold: number): RewardParseOutcome {
    const lines = content
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0);

    if (lines.length === 0) {
        return { Ok: false, Error: 'reward.txt is empty.' };
    }

    if (lines.length === 1 && NUMBER_LINE_REGEX.test(lines[0])) {
        const value = Number(lines[0]);
        return buildNumericReward('reward.txt', value, passThreshold);
    }

    const subscores: Record<string, number> = Object.create(null) as Record<string, number>;
    const warnings: string[] = [];
    for (const line of lines) {
        const match = KEY_VALUE_LINE_REGEX.exec(line);
        if (!match) {
            return { Ok: false, Error: `Unrecognized line in reward.txt: "${line}".` };
        }
        const key = match[1];
        if (FORBIDDEN_KEYS.has(key)) {
            return { Ok: false, Error: `Forbidden key "${key}" in reward.txt.` };
        }
        if (!NUMBER_LINE_REGEX.test(match[2])) {
            return { Ok: false, Error: `Non-numeric value for "${key}" in reward.txt.` };
        }
        const value = Number(match[2]);
        if (!Number.isFinite(value)) {
            return { Ok: false, Error: `Non-finite numeric value for "${key}" in reward.txt.` };
        }
        subscores[key] = value;
    }

    const aggregate = subscores.aggregate ?? subscores.reward ?? subscores.score;
    if (aggregate === undefined) {
        const values = Object.values(subscores);
        const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
        warnings.push('Derived aggregate reward as arithmetic mean of key=value entries.');
        return {
            Ok: true,
            Reward: {
                Format: 'reward.txt',
                Aggregate: mean,
                Passed: mean >= passThreshold,
                Subscores: subscores,
                Warnings: warnings,
            },
        };
    }

    return {
        Ok: true,
        Reward: {
            Format: 'reward.txt',
            Aggregate: aggregate,
            Passed: aggregate >= passThreshold,
            Subscores: subscores,
            Warnings: warnings,
        },
    };
}

function buildNumericReward(
    format: 'reward.json' | 'reward.txt',
    value: number,
    passThreshold: number,
    explicitPassed?: boolean,
): RewardParseOutcome {
    if (!Number.isFinite(value)) {
        return { Ok: false, Error: `Reward value in ${format} must be finite.` };
    }
    return {
        Ok: true,
        Reward: {
            Format: format,
            Aggregate: value,
            Passed: explicitPassed ?? value >= passThreshold,
            Subscores: {},
            Warnings: [],
        },
    };
}

function checkJsonDepth(value: unknown, depth: number, maxDepth: number): string | null {
    if (depth > maxDepth) {
        return `reward.json exceeds maximum nesting depth of ${maxDepth}.`;
    }
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            const err = checkJsonDepth(item, depth + 1, maxDepth);
            if (err) return err;
        }
        return null;
    }
    for (const val of Object.values(value as Record<string, unknown>)) {
        const err = checkJsonDepth(val, depth + 1, maxDepth);
        if (err) return err;
    }
    return null;
}
