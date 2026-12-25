import { describe, expect, it } from 'vitest';
import { ParseHarborReward } from '../reward-parser.js';

describe('reward-parser', () => {
    it('parses structured reward.json with aggregate, passed, and subscores', () => {
        const json = JSON.stringify({
            taskId: 'harbor-fls-017',
            sandboxProvider: 'Substrate',
            networkPolicy: 'none',
            aggregate: 0.92,
            passed: true,
            subscores: { compile: 1, fls_guard: 0.9, lint: 'ignored' },
        });
        const res = ParseHarborReward(json, 'logs/verifier/reward.json');
        expect(res.Ok).toBe(true);
        expect(res.Reward?.Format).toBe('reward.json');
        expect(res.Reward?.Aggregate).toBe(0.92);
        expect(res.Reward?.Passed).toBe(true);
        expect(res.Reward?.Subscores).toEqual({ compile: 1, fls_guard: 0.9 });
        expect(res.Reward?.Warnings.length).toBe(1);
    });

    it('parses numeric and boolean reward.json payloads', () => {
        const numRes = ParseHarborReward('0.75', 'reward.json', { PassThreshold: 0.7 });
        expect(numRes.Ok).toBe(true);
        expect(numRes.Reward?.Aggregate).toBe(0.75);
        expect(numRes.Reward?.Passed).toBe(true);

        const boolRes = ParseHarborReward('false', 'reward.json');
        expect(boolRes.Ok).toBe(true);
        expect(boolRes.Reward?.Aggregate).toBe(0);
        expect(boolRes.Reward?.Passed).toBe(false);
    });

    it('parses plain numeric and key=value reward.txt payloads', () => {
        const scalar = ParseHarborReward('1\n', 'reward.txt');
        expect(scalar.Ok).toBe(true);
        expect(scalar.Reward?.Aggregate).toBe(1);
        expect(scalar.Reward?.Passed).toBe(true);

        const fail = ParseHarborReward('0.0', 'reward.txt');
        expect(fail.Ok).toBe(true);
        expect(fail.Reward?.Passed).toBe(false);

        const kv = ParseHarborReward('unit=1.0\nlint=0.5\n', 'reward.txt', { PassThreshold: 0.7 });
        expect(kv.Ok).toBe(true);
        expect(kv.Reward?.Aggregate).toBe(0.75);
        expect(kv.Reward?.Passed).toBe(true);
        expect(kv.Reward?.Subscores).toEqual({ unit: 1, lint: 0.5 });
        expect(kv.Reward?.Warnings.length).toBe(1);
    });

    it('rejects prototype pollution, deep nesting, oversized files, and bad formats', () => {
        expect(ParseHarborReward('{"__proto__":{"x":1},"aggregate":1}', 'reward.json').Ok).toBe(false);
        expect(ParseHarborReward('__proto__=1', 'reward.txt').Ok).toBe(false);
        expect(ParseHarborReward('{"aggregate":1,"a":{"b":{"c":{"d":1}}}}', 'reward.json', { Limits: { MaxJsonDepth: 2 } }).Ok).toBe(false);
        expect(ParseHarborReward('1'.repeat(200), 'reward.txt', { Limits: { MaxRewardBytes: 64 } }).Ok).toBe(false);
        expect(ParseHarborReward('NaN', 'reward.txt').Ok).toBe(false);
        expect(ParseHarborReward('Infinity', 'reward.txt').Ok).toBe(false);
        expect(ParseHarborReward('1', 'reward.yaml').Ok).toBe(false);
        expect(ParseHarborReward('{"passed":true}', 'reward.json').Ok).toBe(false);
        expect(ParseHarborReward('   ', 'reward.txt').Ok).toBe(false);
    });
});
